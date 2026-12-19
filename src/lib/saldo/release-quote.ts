/**
 * Let a quote go, and learn the truth about it.
 *
 * The server answers under the restaurant's money lock, so this also settles a
 * payment whose answer was lost: "released" means it can never be collected,
 * "settled" means it already was. "unknown" is no answer at all, and must never
 * be read as either.
 */
export type QuoteFate = "released" | "settled" | "unknown";

export async function releaseQuote(quoteId: string): Promise<QuoteFate> {
  try {
    const res = await fetch("/api/saldo/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quoteId }),
    });
    if (res.ok) return "released";
    const { refusal } = (await res.json()) as { refusal?: string };
    if (refusal === "quote_settled") return "settled";
    // No such quote at this restaurant: there is nothing to collect.
    return refusal === "quote" ? "released" : "unknown";
  } catch {
    return "unknown";
  }
}
