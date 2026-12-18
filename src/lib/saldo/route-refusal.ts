import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import type { SaldoRefusal } from "./refusal";

/** A load refusal as a route answers it: its message key and status. */
const LOAD_REFUSALS: Partial<Record<SaldoRefusal, [string, number]>> = {
  unavailable: ["apiErr.saldoUnavailable", 409],
  frozen: ["apiErr.saldoFrozen", 409],
  credential: ["apiErr.saldoCardUnknown", 404],
  account: ["apiErr.saldoCardUnknown", 404],
  card: ["apiErr.saldoCardUnknown", 404],
  terms: ["apiErr.saldoTerms", 409],
  cap_load: ["apiErr.saldoCapLoad", 409],
  cap_balance: ["apiErr.saldoCapBalance", 409],
  cap_card_24h: ["apiErr.saldoCapDaily", 409],
  cap_venue_exposure: ["apiErr.saldoCapVenue", 409],
  cap_venue_24h: ["apiErr.saldoCapVenue", 409],
  cap_cashier: ["apiErr.saldoCapCashier", 409],
  cashier: ["apiErr.forbidden", 403],
  shift: ["apiErr.saldoNoShift", 409],
  shift_currency: ["apiErr.saldoShiftCurrency", 409],
  terminal_ref: ["apiErr.saldoTerminalRef", 400],
  terminal_ref_used: ["apiErr.saldoTerminalRefUsed", 409],
  stripe_account: ["apiErr.saldoNoCards", 409],
  key_reused: ["apiErr.saldoRetryChanged", 409],
  client_key: ["apiErr.saldoFailed", 400],
};

/**
 * The answer for a refused load: the reason in the caller's language, and the
 * refusal code beside it (`refusal`) so a screen and the api gate can tell one
 * 409 from another. Anything unlisted is a failure of ours, never the caller's.
 */
export async function loadRefusal(refusal: SaldoRefusal | "offline" | null): Promise<NextResponse> {
  if (refusal === "offline") return await apiError("apiErr.saldoOffline", 409, undefined, { refusal });
  const known = refusal ? LOAD_REFUSALS[refusal] : undefined;
  if (!known) return await apiError("apiErr.saldoFailed", 500);
  return await apiError(known[0], known[1], undefined, { refusal });
}
