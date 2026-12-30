import { signCfdiTicketToken } from "@/lib/cfdi-ticket-token";
import { canonicalUuid } from "@/lib/uuid";
import type { ReceiptSource } from "@/lib/receipt-source";

/** Only call with an authorized paid receipt. A part payment has its own
 * folio and amount, so its receipt opens manual intake. `accepted` is the
 * restaurant's `factura_requests_enabled`: false leaves the link out. */
export function receiptFacturaUrl(
  receipt: Pick<ReceiptSource, "restaurantId" | "payment"> & { orders: ReadonlyArray<{ id: string }> },
  site: string | undefined,
  accepted: boolean | null | undefined,
): string | undefined {
  if (accepted === false) return undefined;
  const restaurantId = canonicalUuid(receipt.restaurantId);
  if (!restaurantId) return undefined;
  const path = `/r/${restaurantId}/factura`;
  let base = path;
  try { if (site) base = new URL(path, site).toString(); } catch { return undefined; }
  if (receipt.payment) return base;
  try {
    return `${base}?t=${signCfdiTicketToken({ restaurantId, orderIds: receipt.orders.map(order => order.id) })}`;
  } catch {
    // A receipt still needs to print or email if signing is unavailable.
    return base;
  }
}
