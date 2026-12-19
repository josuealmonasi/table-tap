/**
 * The code printed on an order's ticket, and finding the order again from it.
 *
 * `orderCode` is the first six hex characters of the order's id, so a code is
 * a *prefix* of the primary key — and a prefix search on a uuid is a range
 * between the lowest and highest id that starts with it. That runs on the
 * primary key index, and it stays exact: no casting the column to text, no
 * scanning every order the restaurant has ever served.
 */

const HEX = /^[0-9a-f]{1,8}$/;

/**
 * Hex characters an order code shows.
 *
 * Six, not four. Four is 65,536 codes: 545 orders already expect about two
 * pairs sharing one (n²/2N), and a production audit found three. Six is 16.7
 * million: the same 545 orders expect 0.009 pairs, and a restaurant reaches
 * even odds of one shared code only near 4,800 orders. Search still narrows by
 * time and table, so a rare shared code is a choice, never a wrong sale.
 */
export const ORDER_CODE_LENGTH = 6;
/** What tickets printed before 2026-12-02 carry. Still searched for. */
export const LEGACY_ORDER_CODE_LENGTH = 4;
/** Hex characters a `PAY-` code shows. */
export const PAYMENT_CODE_LENGTH = 8;
const MIN_PAYMENT_CODE_LENGTH = 6;

const hexOf = (id: string) => id.replace(/-/g, "").toLowerCase();

/**
 * The code on an order's ticket, e.g. "ORD-3F9A0C".
 *
 * The one place a code is built. The tracker, tickets, receipts, emails, the
 * board, Cuentas, history and the till all print this, and a cashier types
 * back what a diner reads off any of them.
 */
export function orderCode(id: string): string {
  return "ORD-" + hexOf(id).slice(0, ORDER_CODE_LENGTH).toUpperCase();
}

/** The short code for a table sitting, e.g. "SES-3F9A0C". */
export function sessionCode(id: string): string {
  return "SES-" + hexOf(id).slice(0, ORDER_CODE_LENGTH).toUpperCase();
}

/** The code on a split share's or part payment's receipt, e.g. "PAY-1A2B3C4D". */
export function paymentCode(paymentId: string): string {
  return "PAY-" + hexOf(paymentId).slice(0, PAYMENT_CODE_LENGTH).toUpperCase();
}

/** The half of a uuid string a code can pin down, padded into a full one. */
function pad(hex: string, fill: string): string {
  const full = (hex + fill.repeat(32)).slice(0, 32);
  return [
    full.slice(0, 8),
    full.slice(8, 12),
    full.slice(12, 16),
    full.slice(16, 20),
    full.slice(20, 32),
  ].join("-");
}

/**
 * The id range an order code covers, or null when the text isn't one.
 *
 * Accepts what somebody actually types off a ticket: `ORD-1960`, `ord1960`,
 * or just `1960`. Anything else — a table name, a dish — is not a code, and
 * the caller searches for it another way.
 */
export function orderCodeRange(query: string): { from: string; to: string } | null {
  const hex = orderCodeHex(query);
  return hex ? { from: pad(hex, "0"), to: pad(hex, "f") } : null;
}

/**
 * The hex an order code query pins down, lowercase, or null when it isn't one.
 *
 * Both lengths are codes: tickets printed before 2026-12-02 carry four
 * characters and are still in diners' pockets, so `ORD-F4CF` and `ORD-F4CF5A`
 * both search — the shorter one simply covers more ids.
 */
export function orderCodeHex(query: string): string | null {
  const text = query.trim().toLowerCase();
  const labelled = /^ord[\s-]*/.test(text);
  const hex = text.replace(/^ord[\s-]*/, "").replace(/-/g, "");
  if (!HEX.test(hex)) return null;
  // A bare "6" is a table far more often than the start of a code, and codes
  // were never printed shorter than four characters — so a short query only
  // counts as one when it is spelled out with the prefix. Without this,
  // searching for table 6 returned every order whose id begins with a six.
  if (!labelled && hex.length < LEGACY_ORDER_CODE_LENGTH) return null;
  return hex;
}

/** Whether an order's id starts with what an order code query pins down. */
export function idMatchesCode(id: string, query: string): boolean {
  const hex = orderCodeHex(query);
  return hex !== null && hexOf(id).startsWith(hex);
}

/**
 * The distinct codes a code search matched, when it matched more than one.
 *
 * Empty when the query is not a code or names a single order. A four-character
 * code from an old ticket can belong to two orders; a screen that resolves one
 * order from a code lists these instead of picking one, so whoever is holding
 * the ticket compares the full code (and the table, and the time) and chooses.
 */
export function ambiguousCodes(query: string, orderIds: readonly string[]): string[] {
  if (!orderCodeHex(query)) return [];
  const codes = [...new Set(orderIds.filter(id => idMatchesCode(id, query)).map(orderCode))];
  return codes.length > 1 ? codes.sort() : [];
}

/**
 * The payment id range a `PAY-` code covers, or null when the text isn't one.
 *
 * A split share or a part payment prints its PAYMENT's code — the first eight
 * hex characters of `payments.id` — because that money belongs to no single
 * order. It is resolved to orders on the server (`/api/orders/by-payment`),
 * since the ledger is never readable from a browser.
 *
 * The `PAY` label is required: four bare hex characters already mean an order
 * code, and guessing which one somebody meant would find the wrong sale.
 */
export function paymentCodeRange(query: string): { from: string; to: string } | null {
  const text = query.trim().toLowerCase();
  const match = /^pay[\s-]*([0-9a-f-]+)$/.exec(text);
  if (!match) return null;
  const hex = match[1].replace(/-/g, "");
  if (!HEX.test(hex) || hex.length < MIN_PAYMENT_CODE_LENGTH) return null;
  return { from: pad(hex, "0"), to: pad(hex, "f") };
}

/**
 * What somebody means when they type a table.
 *
 * Labels are stored as the restaurant wrote them — "6", "Patio 3" — but the
 * word in front of the number is how everyone says it out loud, and the search
 * box invites it. Without this, "Mesa 6" found nothing at table 6.
 */
export function tableLabelQuery(query: string): string {
  return query.trim().replace(/^(mesa|table)\s+/i, "");
}

/**
 * A search term, safe to put inside a PostgREST `or()` filter.
 *
 * `or()` takes ONE raw string and splits it on commas, so a diner called
 * "Perez, Juan" would not merely fail to be found — the half after the comma
 * would be read as another condition, and `x,customer_name.not.is.null` would
 * be read as a filter somebody typed into a search box.
 *
 * Wrapping the value in double quotes is what the grammar provides for, so the
 * only characters that still need escaping are the quote itself and the
 * backslash that escapes it. Verified against a real database with a name
 * carrying a comma (found), one carrying quotes (found), and two injected
 * conditions (matched nothing, which is the point).
 */
export function filterValue(query: string): string {
  return `"${query.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
