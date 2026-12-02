import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { rejectionMessage } from "@/lib/cart-rejection";
import { refuseCart, refuseShortStock } from "@/lib/checkout/cart-error";
import { orderableNow } from "@/lib/checkout/orderable-now";
import { payLaterAllowed } from "@/lib/checkout/pay-later";
import { verifiedLines } from "@/lib/checkout/verified-lines";
import { MANAGES, type Role } from "@/lib/membership";
import { can } from "@/lib/plan";
import { frozenBlocks, planBlocks } from "@/lib/plan-guard";
import { getPlan, type RestaurantPlan } from "@/lib/plan-server";
import { promotionsOnSale } from "@/lib/promotions-on-sale";
import type { PromotionWithItems } from "@/lib/promotions";
import { posSuspensionAnswer, suspensionRefusal } from "@/lib/restaurant-suspension";
import type { StockShortfall } from "@/lib/stock";
import { MAX_CARD_CART_LINES } from "@/lib/stripe-limits";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { OrderLineItem } from "@/lib/types";
import { ORDER_CHANNELS, type ChannelPolicy, type GuardStep, type OrderChannel } from "@/lib/order-channels";
import { offlineIntake, offlinePrices, type OfflineIntake, type OfflinePriceInput, type OfflinePrices } from "@/lib/order-guard-offline";

export type { OrderChannel } from "@/lib/order-channels";
type Db = ReturnType<typeof createAdminClient>;

/** A refusal to answer as it is, or the step's result. */
export type Checked<T = object> = { refused: NextResponse } | (T & { refused?: undefined });

export interface GuardRestaurant {
  closing_at?: unknown;
  suspended_at?: unknown;
  accepting_orders?: boolean | null;
  allow_pay_later?: unknown;
  stripe_account_id?: string | null;
  stripe_charges_enabled?: boolean | null;
}

export interface StateInput {
  /** The diner's table, when the order is for one: it needs the dine-in tier. */
  tableId?: string | null;
  /** The till: the device already collected this money (an interrupted online send). */
  held?: boolean;
  /** The till: when the device says it collected the money, or null for a new sale. */
  collectedAt?: string | null;
  /** The till: whether the server queued this sale before a suspension. */
  queuedBefore?: () => Promise<boolean>;
}

export type MethodInput =
  | { payLater: unknown; restaurant: GuardRestaurant }
  | { pay: "cash" | "card" | "account" };

const refused = async (response: Promise<NextResponse | null> | NextResponse | null) => {
  const r = await response;
  return r ? { refused: r } : null;
};

/**
 * The app-side preconditions of a new order, in one fixed order per channel
 * (ORDER_CHANNELS). Each route opens one guard and walks its steps; a step run
 * before the ones its channel lists ahead of it throws, so a path cannot get
 * verified lines while skipping a check. The SQL keeps what only a
 * transaction can hold: the closing trigger, stock under lock, the sitting lock.
 */
export class OrderGuard {
  readonly policy: ChannelPolicy;
  private readonly ran = new Set<GuardStep>();
  private db: Db | null = null;
  private onOpenMenu: (menuId: string | null) => boolean = () => false;
  private catalogRevision = "";
  private held = false;
  private verified: OrderLineItem[] = [];
  /** The diner's plan, read by the state step. */
  plan: RestaurantPlan | null = null;

  constructor(readonly channel: OrderChannel, readonly restaurantId: string) {
    this.policy = ORDER_CHANNELS[channel];
  }

  /** False when the channel only queues a receipt for a manager. */
  get rings(): boolean { return this.policy.rings; }

  private enter(step: GuardStep) {
    const at = this.policy.steps.indexOf(step);
    if (at < 0) throw new Error(`order guard: ${this.channel} has no ${step} step`);
    const missing = this.policy.ordered ? this.policy.steps.slice(0, at).filter(s => !this.ran.has(s)) : [];
    if (missing.length) throw new Error(`order guard: ${this.channel} ran ${step} before ${missing.join(", ")}`);
    this.ran.add(step);
  }

  /** Plan and role before anything is read from the request. */
  async access(role?: Role): Promise<NextResponse | null> {
    this.enter("access");
    const id = this.restaurantId;
    if (this.channel === "recover") return role && MANAGES(role) ? null : await apiError("apiErr.forbidden", 403);
    const frozen = await frozenBlocks(id);
    if (frozen) return frozen;
    if (this.channel === "waiter") return await planBlocks(id, "dineIn") ?? await planBlocks(id, "waiterService");
    return await planBlocks(id, "pos");
  }

  /** What the payment method needs from the plan and the restaurant. */
  async method(input: MethodInput): Promise<Checked<{ deferred: boolean }>> {
    this.enter("method");
    if ("pay" in input) {
      return (input.pay === "account" ? await refused(planBlocks(this.restaurantId, "openAccounts")) : null) ?? { deferred: false };
    }
    // Pay later is decided from the database and the plan (`payLaterAllowed`).
    const deferred = Boolean(input.payLater) && payLaterAllowed(input.restaurant.allow_pay_later, this.plan?.limits);
    if (input.payLater && !deferred) return { refused: await apiError("apiErr.payLaterNotAllowed", 403) };
    // No card without a connected account to send the money to; a deferred order takes no card.
    if (!deferred && (!input.restaurant.stripe_account_id || !input.restaurant.stripe_charges_enabled)) {
      return { refused: await apiError("apiErr.noCardPayments", 409) };
    }
    return { deferred };
  }

  /** Closing, suspended, accepting, the diner's plan, and a menu serving now. */
  async state(db: Db, restaurant: GuardRestaurant, input: StateInput = {}): Promise<NextResponse | null> {
    this.enter("state");
    this.db = db;
    this.held = Boolean(input.held);
    if (restaurant.closing_at) return await this.refuseClosing();
    if (this.channel === "till") {
      const answer = await posSuspensionAnswer(restaurant.suspended_at, input.collectedAt ?? null, await input.queuedBefore?.());
      if (answer) return answer;
    } else {
      const suspended = await suspensionRefusal(restaurant.suspended_at);
      if (suspended) return suspended;
    }
    if (this.channel === "diner") {
      if (!restaurant.accepting_orders) return await apiError("apiErr.notAccepting", 409);
      // Caja takes the order at the register, never from the diner's phone.
      this.plan = await getPlan(this.restaurantId);
      if (this.plan && !can(this.plan.limits, "onlineOrdering")) return await apiError("apiErr.orderAtRegister", 409);
      // A retained table after a downgrade does not grant new table orders.
      if (input.tableId && (!this.plan || !can(this.plan.limits, "dineIn"))) {
        return await apiError("plan.needs.dineIn", 403, { plan: "Servicio" });
      }
    }
    // A menu switched off, or outside its hours, stops being orderable (`orderableNow`).
    const { closedNow, onOpenMenu, catalogRevision } = await orderableNow(db, this.restaurantId);
    if (closedNow) return await apiError("apiErr.closedNow", 409);
    this.onOpenMenu = onOpenMenu;
    this.catalogRevision = catalogRevision;
    return null;
  }

  /** The cart from the database: available, on an open menu, no extra alone, DB prices. */
  async lines(items: OrderLineItem[]): Promise<Checked<{
    lines: OrderLineItem[]; promotions: PromotionWithItems[]; catalogRevision: string;
  }>> {
    this.enter("lines");
    const db = this.db!;
    const diner = this.channel === "diner";
    const promotions = diner
      ? await promotionsOnSale(db, this.restaurantId, { activeOnly: true })
      : await promotionsOnSale(db, this.restaurantId);
    // Stripe Checkout takes 100 line items: the card path has a lower ceiling.
    const result = await verifiedLines(db, this.restaurantId, diner
      ? { items, promotions, onOpenMenu: this.onOpenMenu, maxLines: MAX_CARD_CART_LINES }
      : { items, promotions, onOpenMenu: this.onOpenMenu });
    if (!result.ok) {
      if (!result.rejection) return { refused: await apiError("apiErr.verifyItems", 400) };
      if (diner) return { refused: await refuseCart(result.rejection) };
      const { key, vars } = rejectionMessage(result.rejection);
      return { refused: await apiError(key, 400, vars) };
    }
    this.verified = result.lines;
    return { lines: result.lines, promotions, catalogRevision: this.catalogRevision };
  }

  /**
   * Never more than the diner reviewed: refused with today's prices, after
   * `giveBack` returns what was claimed for it.
   */
  async reviewedTotal(total: number, reviewed: unknown, giveBack: () => Promise<void>): Promise<NextResponse | null> {
    if (typeof reviewed !== "number" || total <= reviewed + 0.005) return null;
    await giveBack();
    const prices = Object.fromEntries(this.verified.filter(l => !l.comboId).map(l => [l.itemId, l.price]));
    return await apiError("apiErr.pricesChanged", 409, undefined, { code: "prices_changed", prices });
  }

  /** The register retains money that was already collected. */
  async refuseCatalogChanged(): Promise<NextResponse> {
    return await apiError("apiErr.orderCatalogChanged", 409, undefined,
      this.channel === "till" && this.held ? { held: true } : undefined);
  }

  /** The channel's answer when a dish ran short, here or under the writer's lock. */
  async refuseShortStock(short: StockShortfall[]): Promise<NextResponse> {
    return this.channel === "diner"
      ? await refuseShortStock(short)
      : NextResponse.json({ short, code: "outOfStock" }, { status: 409 });
  }

  /** The channel's answer to a closing restaurant, before the write or from the trigger (PT423). */
  async refuseClosing(): Promise<NextResponse> {
    if (this.channel === "till") return await apiError("apiErr.restaurantClosing", 409, undefined, { held: this.held });
    if (this.channel === "offline" || this.channel === "recover") {
      return await apiError("apiErr.restaurantClosing", 409, undefined, { held: true, reviewReason: "apiErr.restaurantClosing" });
    }
    return await apiError("apiErr.restaurantClosing", 409);
  }

  /** An offline receipt: a frozen or downgraded plan, or a suspension, queues it for a manager. */
  async intake(db: Db): Promise<OfflineIntake> {
    if (this.channel !== "offline" && this.channel !== "upload") throw new Error(`order guard: ${this.channel} has no intake step`);
    this.enter("intake");
    return await offlineIntake(db, this.restaurantId);
  }

  /** An offline receipt repriced on today's menu; on recover the manager accepts the collected price. */
  async prices(db: Db, input: OfflinePriceInput): Promise<Checked<OfflinePrices>> {
    this.enter("prices");
    return await offlinePrices(db, this.restaurantId, input, this.channel === "recover");
  }
}

/** Opens the guard for one new order on one channel. */
export function guardOrder(ctx: { channel: OrderChannel; restaurantId: string }): OrderGuard {
  return new OrderGuard(ctx.channel, ctx.restaurantId);
}
