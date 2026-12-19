import { NextRequest, NextResponse } from "next/server";
import { actingManager } from "@/lib/api-guard";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { createAdminClient } from "@/lib/supabase/admin";
import { everyRow, everyRowIn } from "@/lib/paged";
import { attributionEntriesOk, attributionEvidenceOk, toCents, type AttributionEntry } from "@/lib/payment-attribution-rules";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const db = createAdminClient();
  const id = req.nextUrl.searchParams.get("id");
  if (!id) {
    const receipts = await everyRow((a, b) => db.from("payments")
      .select("id, amount, tip, method, actor_email, created_at, currency")
      .eq("restaurant_id", actor.restaurantId).eq("allocation_quality", "unresolved")
      .order("id").range(a, b), "the receipts needing attribution");
    return NextResponse.json({ receipts });
  }
  const { data: p, error } = await db.from("payments").select("amount, tip, order_id, session_id, account_id, currency, allocation_origin")
    .eq("restaurant_id", actor.restaurantId).eq("id", id).eq("allocation_quality", "unresolved").maybeSingle();
  if (error) return await apiError("apiErr.verifyOrders", 503);
  if (!p) return await apiError("apiErr.orderNotFound", 404);
  const orders = await everyRow((a, b) => {
    let q = db.from("orders").select("id, total, tip, currency, status, customer_name, table_label, created_at")
      .eq("restaurant_id", actor.restaurantId);
    if (p.allocation_origin !== "legacy") q = q.eq("written_off", false).neq("status", "cancelled");
    if (p.currency) q = q.eq("currency", p.currency);
    if (p.order_id) q = q.eq("id", p.order_id);
    else if (p.account_id) q = q.eq("account_id", p.account_id);
    else if (p.session_id) q = q.eq("session_id", p.session_id).is("account_id", null);
    else q = q.eq("id", "00000000-0000-0000-0000-000000000000");
    return q.order("created_at").order("id").range(a, b);
  }, "the receipt's eligible orders");
  // What SQL checks, sent with the form so Assign is only offered for a
  // request it accepts: the whole remaining receipt, and no order past what
  // it can still take (sweep-live 10).
  const [placed, taken] = await Promise.all([
    everyRow<{ amount: number; tip: number }>((a, b) => db.from("payment_allocations").select("amount, tip")
      .eq("payment_id", id).order("id").range(a, b), "the receipt's allocations"),
    everyRowIn<{ order_id: string; amount: number }>(orders.map(o => o.id), (slice, a, b) => db.from("payment_allocations")
      .select("order_id, amount").in("order_id", slice).order("id").range(a, b), "the orders' allocations"),
  ]);
  const remaining = {
    amount: (toCents(Number(p.amount)) - placed.reduce((s, r) => s + toCents(Number(r.amount)), 0)) / 100,
    tip: (toCents(Number(p.tip)) - placed.reduce((s, r) => s + toCents(Number(r.tip)), 0)) / 100,
  };
  const used = new Map<string, number>();
  for (const r of taken) used.set(r.order_id, (used.get(r.order_id) ?? 0) + toCents(Number(r.amount)));
  const candidates = orders.map(o => ({ ...o, capacity: (toCents(Number(o.total)) - (used.get(o.id) ?? 0)) / 100 }));
  const assignable = candidates.filter(o => o.capacity > 0);
  const components = new Map<string, { principal: number; tip: number; breakdown_unknown: boolean }>();
  // Reuse the writer's calculation, including historical returns and unknown
  // breakdowns. Bound concurrent reads for receipts spanning many orders.
  for (let start = 0; start < assignable.length; start += 10) {
    const batch = assignable.slice(start, start + 10);
    const capacities = await Promise.all(batch.map(o => db.rpc("order_component_capacity", {
      p_restaurant: actor.restaurantId, p_order: o.id,
    })));
    for (const [index, result] of capacities.entries()) {
      if (result.error || !result.data) return await apiError("apiErr.verifyOrders", 503);
      components.set(batch[index].id, result.data);
    }
  }
  return NextResponse.json({
    remaining,
    canMarkBreakdownUnknown: p.allocation_origin === "legacy",
    orders: candidates.map(o => ({ ...o, componentCapacity: components.get(o.id) ?? null })),
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<{ paymentId?: string; currency?: string; evidence?: string; breakdownUnknown?: boolean; entries?: { orderId: string; amount: number; tip: number }[] }>(req);
  if (!body?.paymentId || typeof body.evidence !== "string" || !attributionEvidenceOk(body.evidence)
    || (body.currency !== undefined && (typeof body.currency !== "string" || !/^[A-Z]{3}$/.test(body.currency)))
    || (body.breakdownUnknown !== undefined && typeof body.breakdownUnknown !== "boolean") || !Array.isArray(body.entries)
    || body.entries.some(e => !e || typeof e !== "object") || !attributionEntriesOk(body.entries as AttributionEntry[])) return await apiError("apiErr.invalidRequest", 400);
  const { data, error } = await createAdminClient().rpc("attribute_payment", {
    p_restaurant: actor.restaurantId, p_payment: body.paymentId, p_actor: actor.email, p_entries: body.entries, p_currency: body.currency ?? null,
    p_evidence: body.evidence.trim().slice(0, 500), p_breakdown_unknown: body.breakdownUnknown ?? false,
  });
  if (error || !data) return await apiError("apiErr.attributionChanged", 409);
  return NextResponse.json({ ok: true });
}
