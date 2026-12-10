import { localDayKey, startOfLocalMonth } from "@/lib/day-window";
import { everyRowByCreation, everyRowIn } from "@/lib/paged";
import { REQUEST_FIELDS, type InvoiceIdentity, type InvoiceRequest } from "./reads";
import type { FacturasStaff } from "./staff";

export function invoiceMonth(now: Date, zone: string) {
  const month = localDayKey(now, zone).slice(0, 7);
  const from = startOfLocalMonth(now, zone);
  const to = startOfLocalMonth(new Date(from.getTime() + 32 * 86_400_000), zone);
  return { month, from: from.toISOString(), to: to.toISOString() };
}

/** Keep free text inert when the accounting CSV is opened in a spreadsheet. */
export function invoiceCsvCell(value: string | number | boolean | null | undefined): string {
  let cell = String(value ?? "");
  // A visible text prefix survives saving the sheet back to CSV.
  if (/^[\s\uFEFF]*[=+@\-]|^[ \t]*[\t\r\n]/u.test(cell.normalize("NFKC"))) cell = "_ " + cell;
  return '"' + cell.replaceAll('"', '""') + '"';
}

export async function readInvoiceCsv(
  { db, restaurant }: FacturasStaff, window: ReturnType<typeof invoiceMonth>,
): Promise<string> {
  const requests = await everyRowByCreation<InvoiceRequest>(() => db.from("cfdi_requests")
    .select(REQUEST_FIELDS).eq("restaurant_id", restaurant.id)
    .gte("created_at", window.from).lt("created_at", window.to), "monthly invoice requests");
  const identities = await everyRowIn<Pick<InvoiceIdentity, "request_id" | "rfc" | "legal_name">>(
    requests.map(row => row.id),
    (slice, from, to) => db.from("cfdi_request_private").select("request_id, rfc, legal_name")
      .eq("restaurant_id", restaurant.id).in("request_id", slice).order("request_id").range(from, to),
    "monthly invoice identities",
  );
  const byRequest = new Map(identities.map(row => [row.request_id, row]));
  const headings = ["request_id", "created_at", "status", "source", "needs_review", "receipt_folio",
    "reported_purchase_date", "reported_amount", "reported_currency", "cfdi_uuid", "issued_at", "rfc", "legal_name"];
  const rows = requests.map(row => [
    row.id, row.created_at, row.status, row.source, row.needs_review, row.folio,
    row.purchase_date, row.amount, row.currency, row.cfdi_uuid, row.issued_at,
    byRequest.get(row.id)?.rfc, byRequest.get(row.id)?.legal_name,
  ]);
  return "\uFEFF" + [headings, ...rows].map(row => row.map(invoiceCsvCell).join(",")).join("\r\n") + "\r\n";
}
