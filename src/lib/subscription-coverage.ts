import type Stripe from "stripe";

export const PERIOD_GRACE_MS = 3 * 24 * 3600 * 1000;

export function stripeObjectId(value: string | { id: string } | null | undefined): string | undefined {
  return typeof value === "string" ? value : value?.id;
}

/** Paid access follows the billed service dates, which can differ from the
 * subscription's current dates after a failed or voided renewal.
 *
 * Only PAID invoices are read, so an open, void or uncollectible renewal never
 * grants access. A paid recurring line still running counts whatever its
 * price: an admin tier move with no proration bills the new price only from
 * the next invoice, and the period already paid stays paid. */
export async function subscriptionCoverage(
  client: Stripe, sub: Stripe.Subscription, now = Date.now() / 1000, refreshedInvoice?: Stripe.Invoice,
) {
  const [item] = sub.items.data;
  if (!item || sub.items.data.length !== 1) return { paidThrough: 0, recurringThrough: 0 };
  const invoices = refreshedInvoice ? [refreshedInvoice] : (await client.invoices.list({
    subscription: sub.id, status: "paid", limit: 12,
  })).data;
  let paidThrough = 0;
  let recurringThrough = 0;
  let prorationThrough = 0;
  for (const invoice of invoices) {
    if (invoice.status !== "paid" || stripeObjectId(invoice.customer) !== stripeObjectId(sub.customer)) continue;
    // TableTap bills one item. If an operator added other lines, still look
    // for the plan line rather than treating the invoice header as coverage.
    const lines = invoice.lines.has_more && invoice.id
      ? await client.invoices.listLineItems(invoice.id, { limit: 100 })
      : invoice.lines;
    for (const line of lines.data) {
      const details = line.parent?.subscription_item_details;
      const adjustment = line.parent?.invoice_item_details;
      const matchesItem = details?.subscription_item === item.id;
      const matchingProration = (matchesItem && details.proration) || (adjustment?.proration && adjustment.subscription === sub.id);
      if (line.amount < 0 || line.currency !== item.price.currency || line.period.start > now) continue;
      const samePrice = line.pricing?.price_details?.price === item.price.id;
      if (matchesItem && !details.proration) {
        recurringThrough = Math.max(recurringThrough, line.period.end);
        if (samePrice || line.period.end > now) paidThrough = Math.max(paidThrough, line.period.end);
      }
      if (samePrice && matchingProration) prorationThrough = Math.max(prorationThrough, line.period.end);
    }
    if (paidThrough >= item.current_period_end) break;
  }
  // A settled upgrade invoice only pays the difference for an already paid
  // period. It cannot replace an unpaid base renewal.
  return { paidThrough: Math.max(paidThrough, Math.min(recurringThrough, prorationThrough)), recurringThrough };
}
