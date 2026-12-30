import "server-only";
import { normalizeCode } from "@/lib/loyalty/code";
import { codeDigest } from "@/lib/loyalty/credential";
import { cardFace, type CardFace } from "@/lib/loyalty/face";
import { CARD_COLUMNS, cardState, type CardRow } from "@/lib/loyalty/server";
import { callSaldo, type SaldoDb } from "./call";
import type { SaldoCardAction, SaldoCardRequest, SaldoLostAccount, SaldoProof } from "./card-request-view";
import type { SaldoResult } from "./types";

/** A failed read is an error, never "no such account". */
async function row<T>(read: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await read;
  if (error) throw new Error(`Could not read ${what}: ${error.message}`);
  return data;
}

interface Funding { id: string; account_id: string; folio: number; amount_cents: number; credited_at: string }

/** The balance behind a top-up's receipt number, its terminal voucher, or the card itself. */
export async function findLostAccount(db: SaldoDb, restaurantId: string, proof: SaldoProof, value: string): Promise<SaldoLostAccount | null> {
  let accountId: string | null = null;
  let funding: Funding | null = null;
  if (proof === "code") {
    const code = normalizeCode(value);
    const card = code && await row(db.from("loyalty_cards").select("id").eq("restaurant_id", restaurantId)
      .eq("credential_digest", codeDigest(code)).maybeSingle(), "the card");
    const account = card && await row(db.from("saldo_accounts").select("id").eq("restaurant_id", restaurantId)
      .eq("card_id", card.id).maybeSingle(), "the balance account");
    accountId = account ? account.id : null;
  } else {
    if (proof === "folio" && !/^[1-9]\d{0,14}$/.test(value)) return null;
    const topups = db.from("saldo_fundings").select("id, account_id, folio, amount_cents, credited_at")
      .eq("restaurant_id", restaurantId).eq("status", "credited");
    funding = await row<Funding | null>((proof === "folio" ? topups.eq("folio", Number(value))
      : topups.eq("rail", "terminal").eq("source_ref", value)).maybeSingle(), "the top-up");
    accountId = funding?.account_id ?? null;
  }
  if (!accountId) return null;
  const [account, waiting, balance] = await Promise.all([
    row(db.from("saldo_accounts").select("status").eq("restaurant_id", restaurantId).eq("id", accountId).single(), "the balance account"),
    row(db.from("saldo_card_requests").select("id").eq("restaurant_id", restaurantId).eq("account_id", accountId)
      .eq("status", "pending").maybeSingle(), "the requests"),
    row(db.rpc("saldo_balance_v1", { p_restaurant: restaurantId, p_account: accountId }), "the balance"),
  ]);
  const availableCents = Number((balance as { available_cents?: number } | null)?.available_cents);
  if (!Number.isSafeInteger(availableCents)) throw new Error("Could not read the balance: no figure");
  return { accountId, frozen: account?.status === "frozen", availableCents, waiting: waiting !== null,
    topup: funding && { fundingId: funding.id, folio: Number(funding.folio), amountCents: Number(funding.amount_cents), createdAt: funding.credited_at } };
}

/** As long as saldo_decide_card_request_v1 answers a new card again. */
const SEEN_AGAIN_MS = 15 * 60_000;

/** What waits for a second person, and the new cards this login approved minutes ago. */
export async function pendingCardRequests(db: SaldoDb, restaurantId: string, userId: string): Promise<SaldoCardRequest[]> {
  const requests = () => db.from("saldo_card_requests").select("id, action, reason, status, funding_id, requested_by, created_at")
    .eq("restaurant_id", restaurantId);
  const asked = (await Promise.all([
    row(requests().eq("status", "approved").eq("action", "reissue").eq("decided_by", userId)
      .gt("decided_at", new Date(Date.now() - SEEN_AGAIN_MS).toISOString()).order("created_at").limit(100), "the cards just approved"),
    row(requests().eq("status", "pending").order("created_at").limit(100), "the card requests"),
  ])).flatMap(list => list ?? []);
  if (asked.length === 0) return [];
  const [staff, topups] = await Promise.all([
    row(db.from("staff").select("user_id, email").eq("restaurant_id", restaurantId)
      .in("user_id", asked.map(r => r.requested_by as string)), "who asked"),
    row(db.from("saldo_fundings").select("id, folio").eq("restaurant_id", restaurantId)
      .in("id", asked.flatMap(r => r.funding_id ? [r.funding_id as string] : [])), "the receipts"),
  ]);
  return asked.map(r => ({
    id: r.id, action: r.action, reason: r.reason, createdAt: r.created_at, mine: r.requested_by === userId, approved: r.status === "approved",
    folio: Number(topups?.find(f => f.id === r.funding_id)?.folio) || null,
    askedBy: staff?.find(s => s.user_id === r.requested_by)?.email ?? null,
  }));
}

/** Whether this login is the only owner or manager: then nobody else can approve what it asks. */
export async function decidesAlone(db: SaldoDb, restaurantId: string, userId: string): Promise<boolean> {
  return await row<boolean | null>(db.rpc("saldo_sole_owner_v1", { p_restaurant: restaurantId, p_user: userId }), "who may approve") === true;
}

export function requestCardChange(db: SaldoDb, restaurantId: string, actorId: string,
  ask: { accountId: string; action: SaldoCardAction; fundingId: string | null; reason: string }, clientKey: string):
  Promise<SaldoResult<{ id: string; status: string; replayed: boolean }>> {
  return callSaldo(db, "saldo_request_card_change_v1", { p_restaurant: restaurantId, p_account: ask.accountId, p_actor: actorId,
    p_action: ask.action, p_funding: ask.fundingId, p_reason: ask.reason, p_client_key: clientKey });
}

export interface CardDecision {
  id: string;
  action: SaldoCardAction;
  status: "approved" | "rejected";
  card_id: string | null;
  /** The new bearer code: for the customer's hands, never a log. */
  code: string | null;
  replayed: boolean;
}

/** Safe to repeat: the same person gets the same answer for 15 minutes. */
export function decideCardRequest(db: SaldoDb, restaurantId: string, requestId: string, actorId: string, approve: boolean):
  Promise<SaldoResult<CardDecision>> {
  return callSaldo(db, "saldo_decide_card_request_v1", { p_restaurant: restaurantId, p_request: requestId, p_actor: actorId, p_approve: approve });
}

/** The reissued card as the customer saves it. */
export async function reissuedFace(db: SaldoDb, restaurantId: string, cardId: string, code: string, origin: string): Promise<CardFace> {
  const [card, restaurant, program] = await Promise.all([
    row(db.from("loyalty_cards").select(CARD_COLUMNS).eq("restaurant_id", restaurantId).eq("id", cardId).single<CardRow>(), "the card"),
    row(db.from("restaurants").select("name, logo, logo_url").eq("id", restaurantId).single(), "the restaurant"),
    row(db.from("loyalty_programs").select("reward").eq("restaurant_id", restaurantId).maybeSingle(), "the program"),
  ]);
  const state = card && await cardState(card, program?.reward ?? "");
  if (!state || !restaurant) throw new Error("Could not read the reissued card");
  return cardFace(restaurant, { code, ...state }, origin);
}
