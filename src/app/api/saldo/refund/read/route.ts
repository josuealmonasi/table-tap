import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingManagerWithRestaurant } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { isRateLimited } from "@/lib/rate-limit";
import { normalizeCode } from "@/lib/loyalty/code";
import { codeDigest } from "@/lib/loyalty/credential";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
const NO_STORE = { headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } };
const LIMIT = 100;

export async function POST(req: NextRequest) {
  const found = await actingManagerWithRestaurant();
  if (!found) return await apiError("apiErr.forbidden", 403);
  if (await isRateLimited(`saldo-refund-read:${found.actor.restaurantId}:${found.userId}`, 30, 60, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }
  const body = await jsonBody<{ code?: unknown }>(req);
  const code = typeof body?.code === "string" ? normalizeCode(body.code) : null;
  const db = createAdminClient();
  const restaurantId = found.actor.restaurantId;
  const [refundsResult, obligationsResult] = await Promise.all([
    db.from("saldo_refunds").select("id, funding_id, amount_cents, status, created_at, completed_at, rail, account_id")
      .eq("restaurant_id", restaurantId).in("status", ["pending", "failed"]).order("created_at", { ascending: false }).limit(LIMIT + 1),
    db.from("saldo_refund_obligations").select("id, funding_id, amount_cents, status, created_at, completed_at")
      .eq("restaurant_id", restaurantId).in("status", ["due", "retrying", "failed"]).order("created_at", { ascending: false }).limit(LIMIT + 1),
  ]);
  if (refundsResult.error || obligationsResult.error) return await apiError("apiErr.generic", 500);
  const refunds = refundsResult.data ?? [];
  const obligations = obligationsResult.data ?? [];
  const visibleRefunds = refunds.slice(0, LIMIT);
  const visibleObligations = obligations.slice(0, LIMIT);
  const refundIds = visibleRefunds.map(row => row.id);
  const obligationIds = visibleObligations.map(row => row.id);
  const [attemptsResult, fundingsResult] = await Promise.all([
    db.from("saldo_refund_attempts").select("id, refund_id, obligation_id, status, created_at")
      .eq("restaurant_id", restaurantId).or(`refund_id.in.(${refundIds.join(",") || "00000000-0000-0000-0000-000000000000"}),obligation_id.in.(${obligationIds.join(",") || "00000000-0000-0000-0000-000000000000"})`),
    [...refunds, ...obligations].length
      ? db.from("saldo_fundings").select("id, account_id, rail, amount_cents, created_at, status, entry_id")
        .eq("restaurant_id", restaurantId).in("id", [...new Set([...refunds.map(r => r.funding_id), ...obligations.map(o => o.funding_id)])])
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (attemptsResult.error || fundingsResult.error) return await apiError("apiErr.generic", 500);
  const attempts = attemptsResult.data ?? [];
  const fundingById = new Map((fundingsResult.data ?? []).map(row => [row.id, row]));
  const owed = [...visibleRefunds.map(row => ({ kind: "refund" as const, ...row })),
    ...visibleObligations.map(row => ({ kind: "obligation" as const, ...row }))].map(row => {
      const attempt = attempts.filter(a => row.kind === "refund" ? a.refund_id === row.id : a.obligation_id === row.id)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
      return { kind: row.kind, id: row.id, fundingId: row.funding_id, amountCents: Number(row.amount_cents),
        status: attempt?.status === "pending" || row.status === "retrying" ? "pending" : "failed",
        createdAt: row.created_at, actions: attempt?.status === "pending" || row.status === "retrying" ? [] : ["retry", "cash", "terminal"],
        wayIn: fundingById.get(row.funding_id)?.rail ?? null };
    });
  const owedTruncated = refunds.length > LIMIT || obligations.length > LIMIT;
  if (!code) return NextResponse.json({ owed, owedTruncated }, NO_STORE);
  const digest = codeDigest(code);
  const { data: card, error: cardError } = await db.from("loyalty_cards").select("id")
    .eq("restaurant_id", restaurantId).eq("credential_digest", digest).maybeSingle();
  if (cardError) return await apiError("apiErr.generic", 500);
  if (!card) return NextResponse.json({ owed, account: null, owedTruncated }, NO_STORE);
  const { data: account, error: accountError } = await db.from("saldo_accounts").select("id, status")
    .eq("restaurant_id", restaurantId).eq("card_id", card.id).maybeSingle();
  if (accountError) return await apiError("apiErr.generic", 500);
  if (!account) return NextResponse.json({ owed, account: null, owedTruncated }, NO_STORE);
  const { data: entries, error: entryError } = await db.from("saldo_entries").select("id, amount_cents, created_at")
    .eq("restaurant_id", restaurantId).eq("account_id", account.id).eq("kind", "load").order("created_at", { ascending: false }).limit(LIMIT + 1);
  if (entryError) return await apiError("apiErr.generic", 500);
  const loadEntries = entries ?? [];
  const visibleEntries = loadEntries.slice(0, LIMIT);
  const { data: fundings, error: fundingError } = visibleEntries.length
    ? await db.from("saldo_fundings").select("id, entry_id, rail, amount_cents, credited_at")
      .eq("restaurant_id", restaurantId).eq("account_id", account.id).eq("status", "credited").in("entry_id", visibleEntries.map(e => e.id))
    : { data: [], error: null };
  if (fundingError) return await apiError("apiErr.generic", 500);
  const fundingRows = fundings ?? [];
  const { data: lots, error: lotError } = fundingRows.length
    ? await db.from("saldo_lots").select("id, entry_id, amount_cents")
      .eq("restaurant_id", restaurantId).eq("account_id", account.id).in("entry_id", fundingRows.map(f => f.entry_id))
    : { data: [], error: null };
  if (lotError) return await apiError("apiErr.generic", 500);
  const lotRows = lots ?? [];
  const lotIds = lotRows.map(l => l.id);
  const [draws, returns, refundsForAccount, balance] = await Promise.all([
    lotIds.length ? db.from("saldo_lot_draws").select("lot_id, amount_cents").eq("restaurant_id", restaurantId).in("lot_id", lotIds) : Promise.resolve({ data: [], error: null }),
    lotIds.length ? db.from("saldo_lot_returns").select("lot_id, amount_cents").eq("restaurant_id", restaurantId).in("lot_id", lotIds) : Promise.resolve({ data: [], error: null }),
    db.from("saldo_refunds").select("funding_id, amount_cents, status, created_at").eq("restaurant_id", restaurantId).eq("account_id", account.id),
    db.rpc("saldo_balance_v1", { p_restaurant: restaurantId, p_account: account.id }),
  ]);
  if (draws.error || returns.error || refundsForAccount.error || balance.error) return await apiError("apiErr.generic", 500);
  const fundingByEntry = new Map(fundingRows.map(f => [f.entry_id, f]));
  const topups = visibleEntries.map(entry => {
    const funding = fundingByEntry.get(entry.id); const lot = lotRows.find(item => item.entry_id === entry.id);
    if (!funding || !lot) return null;
    const left = Number(lot.amount_cents) - (draws.data ?? []).filter(d => d.lot_id === lot.id).reduce((sum, d) => sum + Number(d.amount_cents), 0)
      + (returns.data ?? []).filter(b => b.lot_id === lot.id).reduce((sum, b) => sum + Number(b.amount_cents), 0);
    return { fundingId: funding.id, createdAt: funding.credited_at ?? entry.created_at, rail: funding.rail,
      amountCents: Number(funding.amount_cents), leftCents: left, refunds: (refundsForAccount.data ?? []).filter(r => r.funding_id === funding.id) };
  }).filter(Boolean);
  return NextResponse.json({ owed, owedTruncated,
    account: { status: account.status, balance: balance.data, topups, truncated: loadEntries.length > LIMIT } }, NO_STORE);
}
