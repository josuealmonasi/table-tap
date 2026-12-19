import { read, schema } from "./helpers";
import { sqlBody } from "./order-inventory";
import { ORDER_PRECONDITIONS, type OrderChannel, type OrderPrecondition } from "@/lib/order-channels";

/**
 * Every way an order comes into being, and where each precondition lives.
 *
 * The same rule kept separately on several paths, with one path missing it,
 * is how most of this app's bugs looked: coupons judged on dishes on one path
 * and on dishes plus service on another, the sitting lock on the waiter's
 * round but not the diner's pay-later. Since step 2 of the hardening every
 * app-side precondition lives in ONE guard (`src/lib/order-guard.ts`), probed
 * once below (GUARD_PROBES), and each path names its channel in the guard's
 * exemption table (`ORDER_CHANNELS`). What only a transaction can hold — the
 * closing trigger, stock under lock, the sitting lock — is probed per path in
 * `sql`, for each precondition its channel leaves to SQL.
 */

export const PRECONDITIONS = ORDER_PRECONDITIONS;
export type Precondition = OrderPrecondition;

export interface Probe { what: string; test: () => boolean }

export interface OrderPath {
  id: string;
  route: string;
  channel: OrderChannel;
  /** The files that open the channel's guard (`guardOrder`) and walk its steps. */
  guardedIn: string[];
  /** Files in the route's import closure that create orders on this path. */
  writes: string[];
  /** Order-creating RPCs this path calls by name. */
  rpcs: string[];
  /** Probes for each precondition the channel leaves to SQL (or to the writer it calls). */
  sql: Partial<Record<Precondition, Probe[]>>;
}

const has = (file: string, re: RegExp, what = `${file} matches ${re}`): Probe => ({ what, test: () => re.test(read(file)) });
const sqlHas = (fn: string, re: RegExp, what = `${fn}() matches ${re}`): Probe => ({ what, test: () => re.test(sqlBody(fn)) });

export const GUARD = "src/lib/order-guard.ts";
export const GUARD_OFFLINE = "src/lib/order-guard-offline.ts";
const VERIFY_CART = "src/lib/verify-cart.ts";
/** The loop over a cart's plain (non-combo) lines in verifyCart. */
const plainLoop = (): string => {
  const text = read(VERIFY_CART);
  const start = text.indexOf("for (const line of plainLines)");
  return start < 0 ? "" : text.slice(start, text.indexOf("lines.push(", start));
};

/** The BEFORE INSERT trigger on `orders` that refuses every writer once a restaurant is closing. */
export const CLOSING_TRIGGER: Probe = {
  what: "orders has the closing trigger raising PT423",
  test: () => /create trigger a_guard_order_during_restaurant_closure before insert on orders/.test(schema)
    && /errcode = 'PT423'/.test(sqlBody("guard_order_during_restaurant_closure")),
};

/**
 * Each app-side precondition, as the guard implements it. Probed once: every
 * channel that decides a precondition `by` a guard step runs this code.
 */
export const GUARD_PROBES: Record<Exclude<Precondition, "sittingLocked" | "stockReserved" | "catalogCurrent">, Probe[]> = {
  notSuspended: [
    has(GUARD, /await suspensionRefusal\(restaurant\.suspended_at\)/),
    has(GUARD, /await posSuspensionAnswer\(restaurant\.suspended_at, input\.collectedAt \?\? null, await input\.queuedBefore\?\.\(\)\)/),
    has(GUARD_OFFLINE, /Boolean\(stateError \|\| !state \|\| state\.suspended_at\)/),
    has("src/lib/offline-intake.ts", /else if \(suspended\) reason = "apiErr\.restaurantSuspended"/),
  ],
  notClosing: [has(GUARD, /if \(restaurant\.closing_at\) return await this\.refuseClosing\(\)/), CLOSING_TRIGGER],
  planAllows: [
    has(GUARD, /await frozenBlocks\(id\)/),
    has(GUARD, /planBlocks\(id, "dineIn"\) \?\? await planBlocks\(id, "waiterService"\)/),
    has(GUARD, /return await planBlocks\(id, "pos"\)/),
    has(GUARD, /planBlocks\(this\.restaurantId, "openAccounts"\)/),
    has(GUARD, /!restaurant\.accepting_orders/),
    has(GUARD, /!can\(this\.plan\.limits, "onlineOrdering"\)/),
    has(GUARD, /input\.tableId && \(!this\.plan \|\| !can\(this\.plan\.limits, "dineIn"\)\)/),
    has(GUARD, /payLaterAllowed\(/),
    has(GUARD_OFFLINE, /await frozenBlocks\(restaurantId\) \?\? await planBlocks\(restaurantId, "pos"\)/),
  ],
  menuOpen: [has(GUARD, /await orderableNow\(db, this\.restaurantId\)/), has(GUARD, /if \(closedNow\) return/)],
  itemAvailable: [
    has(GUARD, /await verifiedLines\(db, this\.restaurantId/),
    has(GUARD, /onOpenMenu: this\.onOpenMenu/),
    { what: "verifyCart refuses an unavailable plain line or one off an open menu",
      test: () => /!db\.available \|\| !isOnOpenMenu\(db\.menu_id\)/.test(plainLoop()) },
  ],
  /** A plain line naming an extra (`is_addon`) is refused, not sold as a dish (#766). */
  standaloneDish: [
    { what: "verifyCart's plain-line loop refuses db.is_addon", test: () => /db\.is_addon/.test(plainLoop()) },
    has("src/lib/offline-pricing.ts", /verifyCart\(/, "an offline receipt is repriced through verifyCart"),
  ],
  pricesVerified: [
    has(GUARD, /await verifiedLines\(/),
    has(GUARD, /maxLines: MAX_CARD_CART_LINES/),
    has(GUARD_OFFLINE, /currentOfflinePrice\(/),
    has(GUARD_OFFLINE, /!approved && !sameOfflinePrice\(/),
    sqlHas("record_offline_sale_v2", /offline_pricing_revision_v1\(/),
  ],
};

const SITTING_LOCK = /from table_sessions[\s\S]*?closed_at is null[\s\S]*?for share/;

const CHECKOUT = "src/app/api/checkout/route.ts";
const WAITER = "src/app/api/table-order/route.ts";
const TILL = "src/app/api/pos/order/route.ts";
const RECOVER = "src/app/api/pos/recover/route.ts";
const INTENT = "src/lib/order-intent.ts";
const PAY_NOW_WRITE = "src/lib/checkout/paynow-opening-write.ts";
const OFFLINE = "src/lib/pos-offline.ts";
export const INTAKE = "src/lib/offline-intake.ts";
const UPLOAD = "src/app/api/pos/upload/route.ts";

/** A receipt the till took offline: shared by the till's offline branch and its manager approval. */
const offlineStock = [
  sqlHas("record_offline_sale_v5", /record_offline_sale_v4\(/),
  sqlHas("record_offline_sale_v4", /record_offline_receipt_v1\(/),
  sqlHas("record_offline_receipt_v1", /ring_offline_ticket_v1\(/),
  sqlHas("ring_offline_ticket_v1", /take_offline_stock_v1\(/),
  sqlHas("take_offline_stock_v1", /take_stock_floor\(/, "an offline sale takes its stock down (floored at zero)"),
];
const offlineClosing = [CLOSING_TRIGGER, has(OFFLINE, /RESTAURANT_CLOSING_CODE\) return await guard\.refuseClosing\(\)/)];

export const ORDER_PATHS: OrderPath[] = [
  {
    id: "diner checkout (card, pay-later, counter or table)",
    route: CHECKOUT, channel: "diner", guardedIn: [CHECKOUT], writes: [INTENT, PAY_NOW_WRITE],
    rpcs: ["create_online_order_intent_v2", "create_pay_now_order_v1", "create_pickup_order_v2"],
    sql: {
      catalogCurrent: [
        has(CHECKOUT, /catalogRevision: result\.catalogRevision/),
        sqlHas("create_online_order_intent_v2", /check_online_order_catalog_v1\(/),
        sqlHas("create_pay_now_order_v1", /check_online_order_catalog_v1\(/),
        sqlHas("create_pickup_order_v2", /check_online_order_catalog_v1\(/),
      ],
      stockReserved: [sqlHas("create_pay_now_order_v1", /reserve_stock\(/), sqlHas("create_order_intent", /reserve_stock\(/),
        sqlHas("create_pickup_order_v2", /reserve_stock\(/)],
      sittingLocked: [
        has(CHECKOUT, /dinerMember: sessionId && member \? member : undefined/),
        has(PAY_NOW_WRITE, /rpc\("create_pay_now_order_v1"/),
        sqlHas("create_pay_now_order_v1", SITTING_LOCK),
        sqlHas("create_online_order_intent_v2", /if p_member is not null then[\s\S]*?create_diner_order_intent_v2\(/),
        sqlHas("create_diner_order_intent_v2", SITTING_LOCK),
      ],
    },
  },
  {
    id: "waiter round at a table",
    route: WAITER, channel: "waiter", guardedIn: [WAITER], writes: [INTENT],
    rpcs: ["create_online_order_intent_v2"],
    sql: {
      catalogCurrent: [
        has(WAITER, /catalogRevision: result\.catalogRevision/),
        sqlHas("create_online_order_intent_v2", /check_online_order_catalog_v1\(/),
      ],
      stockReserved: [sqlHas("create_order_intent", /reserve_stock\(/)],
      sittingLocked: [sqlHas("create_online_order_intent_v2", /elsif p_order->>'table_id' is not null then[\s\S]*?create_table_order_intent_v2\(/),
        sqlHas("create_table_order_intent_v2", SITTING_LOCK)],
    },
  },
  {
    id: "till sale (cash, card, onto an account)",
    route: TILL, channel: "till", guardedIn: [TILL], writes: [TILL], rpcs: ["ring_pos_sale_v5", "ring_pos_account_v5", "ring_pos_saldo_sale_v1"],
    sql: {
      catalogCurrent: [has(TILL, /p_revision: result\.catalogRevision/),
        sqlHas("ring_pos_sale_v5", /ring_pos_sale_v4\(/), sqlHas("ring_pos_account_v5", /ring_pos_account_v4\(/),
        sqlHas("ring_pos_sale_v4", /check_online_order_catalog_v1\(/), sqlHas("ring_pos_account_v4", /check_online_order_catalog_v1\(/),
        sqlHas("ring_pos_saldo_sale_v1", /check_online_order_catalog_v1\(/)],
      stockReserved: [sqlHas("ring_pos_sale_v2", /reserve_stock\(/), sqlHas("ring_pos_account_v2", /reserve_stock\(/),
        sqlHas("ring_pos_saldo_sale_v1", /reserve_stock\(/)],
    },
  },
  {
    id: "offline receipt sent by the till on reconnect",
    route: TILL, channel: "offline", guardedIn: [INTAKE, OFFLINE], writes: [OFFLINE], rpcs: ["record_offline_sale_v5"],
    sql: { notClosing: offlineClosing, stockReserved: offlineStock },
  },
  {
    id: "offline upload (queue only, never rings)",
    route: UPLOAD, channel: "upload", guardedIn: [INTAKE], writes: [OFFLINE], rpcs: ["record_offline_sale_v5"],
    sql: {},
  },
  {
    id: "manager approval of a held offline receipt",
    route: RECOVER, channel: "recover", guardedIn: [OFFLINE], writes: [OFFLINE], rpcs: ["record_offline_sale_v5"],
    sql: { notClosing: offlineClosing, stockReserved: offlineStock },
  },
];

/**
 * How each path's files open its channel's guard. Upload and the till's
 * offline send share receiveOffline, which picks the channel from queueOnly;
 * ringOffline picks offline or recover from the manager's approval.
 */
export const OPENS: Record<OrderChannel, RegExp> = {
  diner: /guardOrder\(\{ channel: "diner"/,
  waiter: /guardOrder\(\{ channel: "waiter"/,
  till: /guardOrder\(\{ channel: "till"/,
  offline: /guardOrder\(\{ channel: (?:queueOnly \? "upload" : "offline"|approval \? "recover" : "offline")/,
  upload: /guardOrder\(\{ channel: queueOnly \? "upload" : "offline"/,
  recover: /guardOrder\(\{ channel: approval \? "recover" : "offline"/,
};

/**
 * Every SQL function that creates an order. entry = called by name from src;
 * internal = called only by another listed function; legacy = called by
 * nothing, kept for a deployed route during a rollout.
 */
export const ORDER_SQL: Record<string, "entry" | "internal" | "legacy"> = {
  create_online_order_intent_v1: "legacy",
  create_online_order_intent_v2: "entry",
  create_diner_card_order_v1: "legacy",
  create_pay_now_order_v1: "entry",
  create_pickup_order_v2: "entry",
  ring_pos_sale_v5: "entry",
  ring_pos_account_v5: "entry",
  ring_pos_saldo_sale_v1: "entry",
  record_offline_sale_v5: "entry",
  ring_pos_sale_v4: "internal",
  ring_pos_account_v4: "internal",
  record_offline_sale_v4: "internal",
  create_order_intent: "internal",
  create_table_order_intent_v2: "internal",
  create_diner_order_intent_v1: "internal",
  create_diner_order_intent_v2: "internal",
  create_diner_order_v1: "legacy",
  create_table_order_v2: "legacy",
  ring_pos_sale_v3: "internal",
  ring_pos_account_v3: "internal",
  record_offline_sale_v3: "legacy",
  record_offline_receipt_v1: "internal",
  ring_offline_ticket_v1: "internal",
  pos_insert_order: "internal",
  ring_pos_sale_v2: "internal",
  ring_pos_account_v2: "internal",
  record_offline_sale_v2: "internal",
  record_offline_sale: "internal",
  ring_pos_sale: "legacy",
  ring_pos_account: "legacy",
};
