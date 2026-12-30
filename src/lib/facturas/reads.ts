import { LEGACY_ORDER_CODE_LENGTH, ORDER_CODE_LENGTH, orderCodeHex, orderCodeRange, paymentCodeRange } from "@/lib/order-code";
import { ordersForPaymentCode } from "@/lib/payment-code-orders";
import { everyRow } from "@/lib/paged";
import type { CfdiFileKind } from "./files";
import { invoiceActorNames } from "./actors";
import type { FacturasStaff } from "./staff";

export const STATUSES = ["new", "in_progress", "issued", "rejected"] as const;
export type InvoiceStatus = (typeof STATUSES)[number];
export const INBOX_SIZE = 20;

export interface InvoiceRequest {
  id: string;
  status: InvoiceStatus;
  source: "manual" | "ticket" | "assisted";
  folio: string | null;
  purchase_date: string | null;
  amount: number | null;
  currency: string | null;
  needs_review: boolean;
  cfdi_uuid: string | null;
  issued_at: string | null;
  rejection_reason: string | null;
  created_at: string;
}

export interface InvoiceIdentity {
  request_id: string;
  rfc: string;
  legal_name: string;
  fiscal_cp: string;
  regimen: string;
  uso_cfdi: string;
  email: string | null;
}

export interface InvoiceOrder {
  id: string;
  total: number;
  currency: string;
  created_at: string;
  offline_at: string | null;
}

interface InvoiceEvent { id: number; action: string; actor: string; at: string }

export const REQUEST_FIELDS = "id, status, source, folio, purchase_date, amount, currency, needs_review, cfdi_uuid, issued_at, rejection_reason, created_at";
export const IDENTITY_FIELDS = "request_id, rfc, legal_name, fiscal_cp, regimen, uso_cfdi, email";
const ORDER_FIELDS = "id, total, currency, created_at, offline_at";

export async function readInvoiceInbox({ db, restaurant }: FacturasStaff, status: InvoiceStatus, page: number) {
  const start = (page - 1) * INBOX_SIZE;
  const { data, error } = await db.from("cfdi_requests").select(REQUEST_FIELDS)
    .eq("restaurant_id", restaurant.id).eq("status", status)
    .order("created_at", { ascending: false }).order("id", { ascending: false })
    .range(start, start + INBOX_SIZE).returns<InvoiceRequest[]>();
  if (error) throw new Error("Could not read the invoice inbox");
  return { requests: (data ?? []).slice(0, INBOX_SIZE), hasNext: (data?.length ?? 0) > INBOX_SIZE };
}

export async function readInvoiceDetail(staff: FacturasStaff, requestId: string) {
  const { db, restaurant } = staff;
  const { data: request, error } = await db.from("cfdi_requests").select(REQUEST_FIELDS)
    .eq("restaurant_id", restaurant.id).eq("id", requestId).maybeSingle<InvoiceRequest>();
  if (error) throw new Error("Could not read the invoice request");
  if (!request) return null;
  const [identity, claims, files, events] = await Promise.all([
    db.from("cfdi_request_private").select(IDENTITY_FIELDS).eq("restaurant_id", restaurant.id)
      .eq("request_id", requestId).maybeSingle<InvoiceIdentity>(),
    db.from("cfdi_claims").select("order_id").eq("restaurant_id", restaurant.id).eq("request_id", requestId),
    db.from("cfdi_files").select("kind, object_key").eq("restaurant_id", restaurant.id)
      .eq("request_id", requestId).is("purged_at", null).returns<{ kind: CfdiFileKind; object_key: string }[]>(),
    everyRow<InvoiceEvent>((from, to) => db.from("cfdi_events").select("id, action, actor, at")
      .eq("restaurant_id", restaurant.id).eq("request_id", requestId)
      .order("id", { ascending: false }).range(from, to), "invoice events"),
  ]);
  if (identity.error || claims.error || files.error) throw new Error("Could not read the invoice details");
  const ids = (claims.data ?? []).map(row => row.order_id);
  const [orders, actors] = await Promise.all([
    ids.length === 0 ? [] : readOrdersById(db, restaurant.id, ids),
    invoiceActorNames(staff, events.map(event => event.actor)),
  ]);
  // Open requests with a legacy upload need a new validation before issuance.
  const documents = (files.data ?? []).filter(file => request.status !== "in_progress" || file.object_key.split("/").length === 4);
  return { request, identity: identity.data, orders, files: documents.map(file => file.kind), events, actors };
}

async function readOrdersById(db: FacturasStaff["db"], restaurantId: string, ids: string[]): Promise<InvoiceOrder[]> {
  const { data, error } = await db.from("orders").select(ORDER_FIELDS)
    .eq("restaurant_id", restaurantId).in("id", ids).order("id").returns<InvoiceOrder[]>();
  if (error) throw new Error("Could not read invoice orders");
  return data ?? [];
}

export async function findInvoiceOrders({ db, restaurant }: FacturasStaff, query: string): Promise<InvoiceOrder[]> {
  // Keep a spaced payment prefix attached so its hex is never treated as an order code.
  const codes = query.toLowerCase().replace(/\b(ord|pay)\s+(?=[0-9a-f])/g, "$1-")
    .split(/[\s,]+/).filter(Boolean).slice(0, 10);
  const matches = await Promise.all([...new Set(codes)].map(async code => {
    const payment = paymentCodeRange(code);
    if (payment) {
      const ids = await ordersForPaymentCode(db, restaurant.id, payment);
      if (!ids.length) return [];
      const { data, error } = await settledOrders().in("id", ids).returns<InvoiceOrder[]>();
      if (error) throw new Error("Could not search invoice orders");
      return data ?? [];
    }
    // A whole printed code only: one or two characters would list the month's sales.
    const length = orderCodeHex(code)?.length ?? 0;
    const order = length === LEGACY_ORDER_CODE_LENGTH || length >= ORDER_CODE_LENGTH ? orderCodeRange(code) : null;
    if (!order) return [];
    const { data, error } = await settledOrders().gte("id", order.from).lte("id", order.to).returns<InvoiceOrder[]>();
    if (error) throw new Error("Could not search invoice orders");
    return data ?? [];
  }));
  return [...new Map(matches.flat().map(order => [order.id, order])).values()];

  function settledOrders() {
    return db.from("orders").select(ORDER_FIELDS).eq("restaurant_id", restaurant.id).eq("paid", true)
      .eq("written_off", false).not("status", "in", "(cancelled,pending_payment)").gt("total", 0)
      .order("id").limit(200);
  }
}
