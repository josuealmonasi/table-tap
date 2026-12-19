import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingCounter } from "@/lib/api-guard";
import { jsonBody } from "@/lib/json-body";
import { isRateLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { saldoAvailable } from "@/lib/saldo/ledger";
import { tillLoad } from "@/lib/saldo/loads";
import { cardAccount, loadAmount, loadKey } from "@/lib/saldo/load-request";
import { loadRefusal } from "@/lib/saldo/route-refusal";

export const runtime = "nodejs";

const SALDO_TILL_ROLES = new Set<string>(["owner", "manager", "cashier"]);

interface TillLoadBody {
  code?: unknown; amountCents?: unknown; rail?: unknown; terminalRef?: unknown;
  termsVersion?: unknown; key?: unknown; offline?: unknown;
}

// POST /api/saldo/till-load { code, amountCents, rail: "cash" | "terminal", terminalRef?, termsVersion, key }
//
// A top-up taken at the till by an owner, manager or cashier, who scans the
// card's QR. Cash goes into the open MXN shift's drawer: money in, never a
// sale. A terminal top-up names the voucher's reference, used once here. The
// evidence and the credit are one database transaction, so a top-up is either
// on the card with its receipt folio or nowhere. Online only: the offline till
// cannot touch saldo (a stale balance at two tills could be spent twice), so a
// queued offline sale shape is refused rather than taken.
export async function POST(req: NextRequest) {
  const actor = await actingCounter();
  // The SQL's own cashier list, checked before the card's code is read: a
  // login that may not load opens no account and records no terms, and gets
  // the same answer whatever code it sent. Not TAKES_COUNTER_ORDERS alone,
  // which may widen for selling without widening who takes saldo money.
  if (!actor || !SALDO_TILL_ROLES.has(actor.role)) return await apiError("apiErr.forbidden", 403);
  const body = await jsonBody<TillLoadBody>(req);
  if (body?.offline !== undefined) return await loadRefusal("offline");
  // Fail closed: this route takes a card credential.
  if (await isRateLimited(`saldo-till:${actor.restaurantId}:${actor.userId}`, 30, 60, "refuse")) {
    return await apiError("apiErr.tooManyWait", 429);
  }
  const amount = loadAmount(body?.amountCents);
  const key = loadKey(body?.key);
  const rail = body?.rail === "cash" || body?.rail === "terminal" ? body.rail : null;
  if (amount === null) return await apiError("apiErr.saldoAmount", 400);
  if (!key || !rail) return await apiError("apiErr.saldoFailed", 400);
  const terminalRef = rail === "terminal" ? (typeof body?.terminalRef === "string" ? body.terminalRef : "") : null;

  const db = createAdminClient();
  if (!(await saldoAvailable(db, actor.restaurantId))) return await loadRefusal("unavailable");
  const card = await cardAccount(db, actor.restaurantId, body?.code, body?.termsVersion, key);
  if (!card.ok) return await loadRefusal(card.refusal);

  const loaded = await tillLoad(db, actor.restaurantId, {
    accountId: card.accountId, digest: card.digest, amountCents: amount, rail, cashierId: actor.userId, terminalRef,
  }, key);
  if (!loaded.ok) return await loadRefusal(loaded.refusal);
  const f = loaded.data;
  return NextResponse.json({ fundingId: f.funding_id, status: f.status, rail: f.rail, amountCents: f.amount_cents,
    folio: f.folio, replayed: f.replayed }, { headers: { "Cache-Control": "private, no-store" } });
}
