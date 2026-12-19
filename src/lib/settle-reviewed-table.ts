import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import type { Actor } from "@/lib/api-guard";
import { recordReviewed } from "@/lib/reviewed-collection";
import { reviewedOrderIds } from "@/lib/reviewed-order-ids";
import { closeBill } from "@/lib/part-payment";
import { formatMoney } from "@/lib/format";
import { isDinerCurrency } from "@/lib/diner-currency";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";

/** Full collection stays available on every plan, with the same reviewed balance. */
export async function settleReviewedTable(actor: Actor, tableId: string, body: { expected?: number; currency?: string; ref?: string; skipTicketEmail?: boolean; orderIds?: unknown }, method: "cash" | "card") {
  if (!isDinerCurrency(body.currency) || !Number.isFinite(body.expected) || Number(body.expected) < 0 || !body.ref) {
    return await apiError("apiErr.invalidRequest", 400);
  }
  const orderIds = reviewedOrderIds(body.orderIds);
  // A prior receipt may have landed while closing failed. Retry only the
  // close; its coverage guard refuses a new round without taking more money.
  // A free bill needs this choice (audit of #648, server F1): "don't send"
  // on a comped table queued it anyway. SQL keeps the collector's choice if
  // a receipt already covered the bill before this retry.
  if (body.expected === 0) {
    if (orderIds === null) return await apiError("apiErr.refreshToCollect", 409);
    const settled = await closeBill(actor, tableId, method, body.currency, body.skipTicketEmail === true, orderIds);
    return settled ? NextResponse.json({ ok: true, settled, amount: 0, tip: 0, currency: body.currency }) : await apiError("apiErr.billChanged", 409);
  }
  // A screen from before the reviewed orders were sent may only replay its
  // saved receipt; a new collection requires a page reload.
  const result = await recordReviewed(actor, { tableId, expected: Number(body.expected), currency: body.currency, skipTicketEmail: body.skipTicketEmail === true, orderIds }, Number(body.expected), 0, method, body.ref);
  if (result.split) return await apiError("apiErr.splitCollectSlots", 409, undefined, { code: "split" });
  if (result.changed && orderIds === null) return await apiError("apiErr.refreshToCollect", 409);
  if (result.changed) return await apiError("apiErr.collectionBalanceChanged", 409, { owed: formatMoney(result.owed, body.currency) }, { owed: result.owed, currency: body.currency });
  if (!result.wrote && !result.refused) return await apiError("apiErr.accountBillPaying", 409);
  const settled = await closeBill(actor, tableId, method, body.currency);
  if (result.wrote) await logEvent({ restaurantId: actor.restaurantId, actor: actor.email, entity: "bill", action: "paid",
    detail: logDetail({ amount: result.landed.toFixed(2), tip: result.tip.toFixed(2), currency: body.currency, method }) });
  return NextResponse.json({ ok: true, settled, duplicate: result.refused, amount: result.landed, tip: result.tip, currency: body.currency });
}
