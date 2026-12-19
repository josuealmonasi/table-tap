import type Stripe from "stripe";
import { stripeLiveMode } from "@/lib/diner-checkout";
import { RecoveryEvidenceError } from "@/lib/recovery/evidence-error";
import { callSaldo, type SaldoDb } from "./call";
import { saldoRefundAttemptId } from "./refund-attempt";
import { saldoRefundObligationId } from "./refund-obligation";

/** Refunds of one charge read in a run: Stripe's pages of 100, far more than a top-up ever has. */
const MAX_PAGES = 10;

interface ChargeRead {
  id: string;
  funding_id: string;
  stripe_account_id: string;
  livemode: boolean;
  stripe_payment_intent: string;
  generation: number;
}

interface DashboardRefund {
  outcome: "applied" | "released" | "ours" | "unsettled";
  clawback_id?: string;
  debited_cents?: number;
  shortfall_cents?: number;
}

/** The refund of ours its metadata names. Anyone with the dashboard can write that, so only the database believes it. */
const claimOf = (refund: Stripe.Refund): string | null => saldoRefundAttemptId(refund) ?? saldoRefundObligationId(refund);
const intentOf = (object: { payment_intent: string | { id: string } | null }) =>
  typeof object.payment_intent === "string" ? object.payment_intent : object.payment_intent?.id ?? null;

/** Every refund Stripe lists on a charge, or an error: a partial list is never acted on as whole. */
async function refundsOf(client: Stripe, read: ChargeRead): Promise<Stripe.Refund[]> {
  const refunds: Stripe.Refund[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const listed = await client.refunds.list({ payment_intent: read.stripe_payment_intent, limit: 100,
      ...(after ? { starting_after: after } : {}) }, { stripeAccount: read.stripe_account_id });
    refunds.push(...listed.data);
    if (!listed.has_more) return refunds;
    after = listed.data.at(-1)?.id;
    if (!after) break;
  }
  throw new Error("Incomplete refunds on a saldo top-up's charge");
}

/**
 * Read a queued top-up charge from Stripe and record every refund on it that
 * is not ours: debited once per Stripe refund, put back once when it failed.
 * Safe to repeat. True once nothing is left to read: one of ours whose answer
 * is not recorded yet keeps the charge queued.
 */
export async function readChargeRefunds(db: SaldoDb, client: Stripe, restaurantId: string, readId: string): Promise<boolean> {
  const { data, error } = await db.from("saldo_charge_reads")
    .select("id, funding_id, stripe_account_id, livemode, stripe_payment_intent, generation")
    .eq("restaurant_id", restaurantId).eq("id", readId).maybeSingle<ChargeRead>();
  if (error) throw new Error(`Could not read the saldo charge: ${error.message}`);
  if (!data) return true;
  if (data.livemode !== stripeLiveMode()) throw new Error("Saldo charge belongs to the other Stripe mode");
  let unsettled = false;
  for (const refund of await refundsOf(client, data)) {
    const recorded = await callSaldo<DashboardRefund>(db, "saldo_record_dashboard_refund_v1", {
      p_restaurant: restaurantId, p_funding: data.funding_id, p_refund_id: refund.id, p_refund_status: refund.status,
      p_stripe_account: data.stripe_account_id, p_livemode: data.livemode, p_payment_intent: intentOf(refund),
      p_currency: refund.currency, p_amount_cents: refund.amount, p_claim: claimOf(refund),
    });
    if (recorded.ok) {
      unsettled ||= recorded.data.outcome === "unsettled";
      continue;
    }
    if (recorded.refusal) throw new RecoveryEvidenceError(`Stripe refund does not match its saldo top-up (${recorded.refusal})`);
    throw new Error(`Could not record the Stripe refund: ${recorded.error}`);
  }
  if (unsettled) return false;
  const finished = await db.rpc("saldo_finish_charge_read_v1",
    { p_restaurant: restaurantId, p_read: data.id, p_generation: data.generation });
  if (finished.error) throw new Error(`Could not finish the saldo charge: ${finished.error.message}`);
  return finished.data === true;
}

/**
 * A signed refund event whose refund is not ours. When its charge is a saldo
 * top-up's, the reading is queued (a failure throws, so Stripe sends it again)
 * and tried now; one that fails is left for recovery. The event's own amount
 * and status are never used. False when the charge is not a top-up's.
 */
export async function recordChargeRefunds(db: SaldoDb, object: Stripe.Refund | Stripe.Charge, account: string | undefined,
  livemode: boolean, client?: Stripe): Promise<boolean> {
  const intent = intentOf(object);
  if (!account || !intent) return false;
  const queued = await db.rpc("saldo_queue_charge_read_v1",
    { p_stripe_account: account, p_livemode: livemode, p_payment_intent: intent });
  if (queued.error) throw new Error(`Could not queue the saldo charge: ${queued.error.message}`);
  if (!queued.data) return false;
  const readId = String(queued.data);
  try {
    const { data } = await db.from("saldo_charge_reads").select("restaurant_id").eq("id", readId)
      .maybeSingle<{ restaurant_id: string }>();
    if (data) await readChargeRefunds(db, client ?? (await import("@/lib/stripe")).stripe, data.restaurant_id, readId);
  } catch (error) {
    console.error("Saldo charge left for recovery", readId, error);
  }
  return true;
}

/**
 * A top-up was just credited: read what Stripe had already refunded of it, if
 * a notice was waiting. Never fails the credit; recovery reads it otherwise.
 */
export async function readQueuedCharge(db: SaldoDb, client: Stripe | undefined, restaurantId: string, fundingId: string): Promise<void> {
  try {
    const { data } = await db.from("saldo_charge_reads").select("id").eq("restaurant_id", restaurantId)
      .eq("funding_id", fundingId).maybeSingle<{ id: string }>();
    if (data) await readChargeRefunds(db, client ?? (await import("@/lib/stripe")).stripe, restaurantId, data.id);
  } catch (error) {
    console.error("Saldo charge left for recovery", fundingId, error);
  }
}
