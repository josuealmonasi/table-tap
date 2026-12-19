import { staffWriteLimited } from "@/lib/staff-request-guard";
import { orderItemsWithRevenue } from "@/lib/order-line-revenue";
import { randomUUID } from "node:crypto";
import { invalidatePublicMenu } from "@/lib/public-menu-cache";
import { orderRequestScope } from "@/lib/order-request";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { actingStaff } from "@/lib/api-guard";
import { TAKES_TABLE_ORDERS } from "@/lib/membership";
import { guardOrder } from "@/lib/order-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { capNote } from "@/lib/notes";
import { priceCart } from "@/lib/pricing";
import { getPlan } from "@/lib/plan-server";
import { toCartPromos } from "@/lib/promotions";
import { raiseStockNotifications } from "@/lib/stock-service";
import { openSession } from "@/lib/table-session";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";
import { recordOrderTaker } from "@/lib/order-taker";
import { can } from "@/lib/plan";
import { uuidOf } from "@/lib/costs/guard";
import { readOrderIntent, writeOrderIntent } from "@/lib/order-intent";
import { orderCode, type OrderLineItem } from "@/lib/types";
import { readWaiterTables } from "@/lib/read-waiter-tables";

export const runtime = "nodejs";

export async function GET() {
  const actor = await actingStaff();
  if (!actor || !TAKES_TABLE_ORDERS(actor.role)) return await apiError("apiErr.forbidden", 403);
  const blocked = await guardOrder({ channel: "waiter", restaurantId: actor.restaurantId }).access();
  if (blocked) return blocked;
  try {
    return NextResponse.json(await readWaiterTables(actor.restaurantId), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return await apiError("apiErr.generic", 500);
  }
}

/**
 * POST /api/table-order — a waiter takes an order at a table.
 *
 * The oldest act in the trade, and the one the app could not do: somebody walks
 * to a table and writes down what the people sitting at it want. Everything
 * around it already existed — the bill, the split, the discount that needs a
 * manager, taking cash at the table — and none of it was reachable, because the
 * order had to start on a diner's phone.
 *
 * Unpaid on purpose. This is a table that settles at the end, which is what
 * `allow_pay_later` has always meant; the money is asked for when they ask for
 * the bill, by whoever is standing there. Nothing here charges anything.
 *
 * The table has to exist. A waiter picks it; they never invent one, so an order
 * can always be found by the label the restaurant already uses for that table.
 */
export async function POST(req: NextRequest) {
  const actor = await actingStaff();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  if (!TAKES_TABLE_ORDERS(actor.role)) return await apiError("apiErr.forbidden", 403);

  // Every precondition of a new order, in the waiter's order (ORDER_CHANNELS):
  // a frozen subscription, then the dine-in and waiter tiers, before the body.
  const guard = guardOrder({ channel: "waiter", restaurantId: actor.restaurantId });
  const blocked = await guard.access();
  if (blocked) return blocked;

  const body = await jsonBody<{
    tableId?: string;
    items?: OrderLineItem[];
    note?: string;
    ref?: string;
  }>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const items = Array.isArray(body.items) ? body.items : [];
  // A table id is a UUID before anything is built from it. «T:H» passed for
  // the table made the old scope of the request equal the new scope of a
  // saved order, and returned that MX$100 order as the replay of a different
  // MX$200 one (cross-review of batch 5).
  if (!uuidOf(body.tableId) || items.length === 0) {
    return await apiError("apiErr.invalidRequest", 400);
  }

  const ref = uuidOf(body.ref);
  if (body.ref !== undefined && !ref) return await apiError("apiErr.invalidRequest", 400);
  // A per-person ceiling, so a waiter cannot flood the kitchen with tickets
  // (security sweep 2026-11-24). The screen's retry reference keeps a resend
  // of one order a replay, not a second ticket.
  if (await staffWriteLimited(actor.email, "table-order")) return await apiError("apiErr.tooManyWait", 429);
  const surface = `table-order:${body.tableId}`;
  const intent = ref ? { restaurantId: actor.restaurantId, ref, scope: orderRequestScope(surface, body), legacyScope: surface } : null;
  if (intent) {
    const previous = await readOrderIntent(intent);
    if (previous?.conflict) return await apiError("apiErr.retryConflict", 409);
    if (previous) return NextResponse.json({ ...previous, code: orderCode(previous.orderId) });
  }

  const db = createAdminClient();

  // The table must be one of this restaurant's. An id from anywhere else finds
  // nothing, and a waiter cannot seat a party at somebody else's table.
  const { data: table } = await db
    .from("restaurant_tables")
    .select("id, label")
    .eq("id", body.tableId)
    .eq("restaurant_id", actor.restaurantId)
    .maybeSingle();
  if (!table) return await apiError("apiErr.tableNotFound", 404);

  // Read with the secret key: the same reason the till does. `public read
  // available menu` gives a browser only what is available, and a waiter needs
  // to price from the row rather than from what a screen last showed.
  const { data: restaurant } = await db
    .from("restaurants")
    .select("id, currency, service_pct, service_enabled, tax_pct, timezone, low_stock_threshold, low_stock_alerts_enabled, suspended_at, closing_at")
    .eq("id", actor.restaurantId)
    .maybeSingle();
  if (!restaurant) return await apiError("apiErr.restaurantNotFound", 404);
  // Closing or suspended takes no new orders (bills already open stay
  // payable), and only a menu serving now can be ordered from: the same
  // decisions a diner's checkout makes, from the same guard.
  const closed = await guard.state(db, restaurant);
  if (closed) return closed;

  // Priced and checked from the rows; extras have their own menu.
  const result = await guard.lines(items);
  if (result.refused) return result.refused;
  const { promotions } = result;
  const verified = result.lines;

  // Prices come from the rows, never from the request — the same rule the
  // diner's checkout and the till both follow. No tip here: the tip is decided
  // when somebody pays, and nobody is paying yet.
  const pricing = priceCart({
    items: verified,
    servicePct: Number(restaurant.service_pct) || 0,
    serviceEnabled: Boolean(restaurant.service_enabled),
    promos: toCartPromos(promotions),
  });

  // A round goes onto the sitting the waiter opened or joined. The order
  // writer holds that sitting open while it saves the round and its stock.
  const sessionId = await openSession(actor.restaurantId, table.id as string, actor.email);
  if (!sessionId) return await apiError("apiErr.tableBillUnavailable", 503);

  const orderRow = {
    restaurant_id: actor.restaurantId,
    table_id: table.id,
    table_label: table.label,
    session_id: sessionId,
    // Straight to the pass, and owing. The kitchen starts cooking; the money
    // is asked for at the end.
    status: "received",
    paid: false,
    pay_method: null,
    subtotal: pricing.subtotal,
    service_fee: pricing.serviceFee,
    tip: 0,
    tax_pct: Number(restaurant.tax_pct) || 0,
    discount: pricing.discount,
    // Nothing reaches Stripe until somebody settles, so there is no
    // application fee to take here.
    platform_fee: 0,
    promo_detail:
      pricing.discount > 0
        ? { item: pricing.itemDiscount, promos: pricing.promoDiscount, coupon: 0 }
        : null,
    total: pricing.total,
    currency: restaurant.currency,
    items: orderItemsWithRevenue(verified, pricing),
    note: capNote(body.note) ?? null,
  };
  const plan = await getPlan(actor.restaurantId);
  const saved = await writeOrderIntent(intent ?? { restaurantId: actor.restaurantId, ref: randomUUID(), scope: surface }, {
    order: orderRow, lines: verified, inventory: Boolean(plan && can(plan.limits, "inventory")),
    threshold: Number(restaurant.low_stock_threshold) || 0, catalogRevision: result.catalogRevision,
  });
  if ("closing" in saved) return await guard.refuseClosing();
  if ("catalogChanged" in saved) return await guard.refuseCatalogChanged();
  if (saved.conflict) return await apiError("apiErr.retryConflict", 409);
  if (saved.sittingClosed) return await apiError("apiErr.tableBillClosed", 409);
  if (saved.short) return await guard.refuseShortStock(saved.short);
  if (saved.low?.some(w => w.stock === 0)) invalidatePublicMenu(actor.restaurantId);
  if (!saved.repeat && restaurant.low_stock_alerts_enabled) await raiseStockNotifications(actor.restaurantId, saved.low ?? []);
  const code = orderCode(saved.orderId);
  // The waiter's name goes on the ticket (owner, 2026-12-08).
  if (!saved.repeat) await recordOrderTaker(db, actor.restaurantId, saved.orderId, actor.email);
  if (!saved.repeat) await logEvent({ restaurantId: actor.restaurantId, actor: actor.email, entity: "order", action: "created",
    detail: logDetail({ code, table: String(saved.table), amount: saved.total.toFixed(2) }) });
  return NextResponse.json(intent ? { ...saved, code } : { orderId: saved.orderId, code, total: saved.total, table: saved.table });
}
