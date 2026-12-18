import { codeDigest } from "@/lib/loyalty/credential";
import { normalizeCode } from "@/lib/loyalty/code";
import { SALDO_TERMS_VERSION, saldoTermsHash } from "@/lib/legal/saldo-terms";
import type { SaldoDb } from "./call";
import { acceptTerms, openAccount } from "./ledger";
import type { SaldoRefusal } from "./refusal";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A top-up's amount in centavos: a whole number of centavos, at least MX$1. The caps are the SQL's. */
export function loadAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 100 && value <= 10_000_000 ? value : null;
}

/** The caller's idempotency key: a retry of the same top-up sends the same one. */
export function loadKey(value: unknown): string | null {
  return typeof value === "string" && value.length >= 8 && value.length <= 150 ? value : null;
}

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export type CardAccount =
  | { ok: true; accountId: string; digest: string }
  | { ok: false; refusal: SaldoRefusal | null };

/**
 * The account behind a card's code at this restaurant, opened on first use,
 * with the terms the customer just accepted recorded on it. The code is the
 * credential: only its keyed digest leaves this function, and it is never
 * logged.
 */
export async function cardAccount(db: SaldoDb, restaurantId: string, rawCode: unknown, termsVersion: unknown,
  key: string): Promise<CardAccount> {
  const code = typeof rawCode === "string" ? normalizeCode(rawCode) : null;
  if (!code) return { ok: false, refusal: "credential" };
  if (termsVersion !== SALDO_TERMS_VERSION) return { ok: false, refusal: "terms" };
  const digest = codeDigest(code);
  const { data: card, error } = await db.from("loyalty_cards").select("id")
    .eq("restaurant_id", restaurantId).eq("credential_digest", digest).maybeSingle();
  if (error) return { ok: false, refusal: null };
  if (!card) return { ok: false, refusal: "credential" };
  const opened = await openAccount(db, restaurantId, card.id);
  if (!opened.ok) return { ok: false, refusal: opened.refusal };
  const accepted = await acceptTerms(db, restaurantId, opened.data.account_id,
    { version: SALDO_TERMS_VERSION, textHash: saldoTermsHash() }, `terms-${key}`);
  if (!accepted.ok) return { ok: false, refusal: accepted.refusal };
  return { ok: true, accountId: opened.data.account_id, digest };
}
