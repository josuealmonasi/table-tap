import { createHmac } from "node:crypto";
import { orderCode } from "@/lib/order-code";
import { findInvoiceOrders } from "./reads";
import type { FacturasStaff } from "./staff";

/** A sale staff may match, without its id: an order's id also opens its receipt and its tracker. */
export interface InvoiceCandidate {
  ref: string;
  code: string;
  total: number;
  currency: string;
  soldAt: string;
}

/** Names one order inside one request, and means nothing anywhere else. */
function matchRef(requestId: string, orderId: string): string {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) throw new Error("Missing invoice match key");
  return createHmac("sha256", secret).update(`cfdi-match-v1|${requestId}|${orderId}`).digest("base64url");
}

export async function invoiceCandidates(staff: FacturasStaff, requestId: string, codes: string): Promise<InvoiceCandidate[]> {
  return (await findInvoiceOrders(staff, codes)).map(order => ({
    ref: matchRef(requestId, order.id), code: orderCode(order.id), total: order.total, currency: order.currency,
    soldAt: order.offline_at ?? order.created_at,
  }));
}

/** The orders behind the chosen refs, found again by the same codes. Null when one is not among them. */
export async function matchedOrderIds(staff: FacturasStaff, requestId: string, codes: string, refs: string[]): Promise<string[] | null> {
  const found = new Map((await findInvoiceOrders(staff, codes)).map(order => [matchRef(requestId, order.id), order.id]));
  const ids = refs.map(ref => found.get(ref));
  return ids.every(id => id !== undefined) ? ids : null;
}
