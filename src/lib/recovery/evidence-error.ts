/** A payment refusal backed by evidence, distinct from a failed read or write. */
export class RecoveryEvidenceError extends Error {}

const CHECKOUT_REFUSALS = new Set([
  "checkout_provenance_changed", "checkout_order_missing", "checkout_currency_changed",
  "checkout_total_changed", "checkout_intent_changed",
]);

/** Only explicit refusals from the checkout RPCs carry permanent evidence. */
export function checkoutWriteError(action: string, error: { code: string; message: string }): Error {
  const message = `${action}: ${error.message}`;
  return error.code === "P0001" && CHECKOUT_REFUSALS.has(error.message)
    ? new RecoveryEvidenceError(message)
    : new Error(message);
}
