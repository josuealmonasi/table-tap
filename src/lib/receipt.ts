import { mailText } from "@/lib/mail-text";
import { loyaltyReceiptLines, type ReceiptLoyalty } from "@/lib/loyalty/receipt";
import type { ReturnComponents } from "@/lib/return-components";
import { receiptReturnRows, type ReceiptReturn } from "@/lib/receipt-returns";
import { receiptCents } from "@/lib/receipt-amount";
import { formatMoney, formatTicketTotal } from "@/lib/format";
import { includedVat, saleVatParts, type VatPart } from "@/lib/ticket-vat";
import { lineUnitPrice, type OrderLineItem } from "@/lib/types";
import { orderCode, paymentCode, sessionCode } from "@/lib/order-code";

export interface ReceiptOrder extends ReceiptLoyalty {
  id: string;
  items: OrderLineItem[] | null;
  subtotal: number | string;
  discount?: number | string | null;
  service_fee?: number | string | null;
  tip?: number | string | null;
  total: number | string;
  tax_pct?: number | string | null;
  currency: string;
  table_label?: string | null;
  session_id?: string | null;
  created_at: string;
  pay_method?: string | null;
  forgiveness?: ReceiptForgiveness;
  return_components?: ReturnComponents;
  returns?: ReceiptReturn[];
}

export interface ReceiptForgiveness {
  id: string;
  previous_total: number | string;
  resulting_total: number | string;
  forgiven: number | string;
  previous_tip: number | string;
  resulting_tip: number | string;
  previous_service_fee: number | string;
  resulting_service_fee: number | string;
}

/** Keep the adjustments this copy included, so a later loss cannot rewrite it. */
export interface ReceiptVersion { adjustmentIds: string[]; returnCopy?: string; slotCopy?: string }

export interface SlotReceiptPayment extends ReceiptLoyalty {
  return_components?: ReturnComponents;
  returns?: ReceiptReturn[];
  id: string;
  amount: number | string;
  tip: number | string;
  currency: string;
  created_at: string;
  slots: number[];
  table_label?: string | null;
  /** The split's frozen debt carried no tips, so every part is all sale (read from the split). */
  parts_without_tips?: boolean;
  /** The split's orders all carry this saved rate; absent when they disagree. */
  tax_pct?: number | null;
}

export interface Receipt {
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The receipt a diner asked for, in both the plain and the rich form.
 *
 * Pure, so the arithmetic and the wording can be argued with in a test rather
 * than discovered in somebody's inbox. It repeats the same three rows the bill
 * showed on the phone — dishes, what came off, what was paid — because a
 * receipt that disagrees with the screen the diner just looked at is worse
 * than no receipt.
 *
 * Nothing in it identifies the diner: they gave us an address to send it to,
 * not permission to write to them.
 */
/** One sold line, as every form of the receipt prints it. */
export interface ReceiptLine { label: string; qty: number | null; name: string; unit: number | null; amount: number }

/** What a receipt says, before it is written as text, HTML or a ticket. */
export interface ReceiptModel {
  code: string;
  sessionCode: string | null;
  orderedAt: string;
  printedAt: string;
  saleType: string;
  cur: string;
  lines: ReceiptLine[];
  rows: [string, string][];
  totalLabel: string;
  paid: number;
  payMethod: string | null;
  /** What `paid` holds at each saved IVA rate — never the tip; null when uncertain (ticket-vat.ts). */
  vatParts: VatPart[] | null;
}

export function receiptModel(
  orders: ReceiptOrder[],
  place: {
    name: string;
    /** IANA zone the restaurant keeps its clock in. */
    timeZone: string;
    /** The language the diner was reading the app in when they asked. */
    locale: string;
  },
  t: (key: string, vars?: Record<string, string | number>) => string,
  payment?: SlotReceiptPayment,
  printedAt = new Date(),
): ReceiptModel {
  // Settling a table pays for several orders at once, so a receipt covers
  // whatever was paid for — one ticket or the whole table. The code names the
  // first of them, which is the one the tip and the discount were recorded on.
  // A slot payment has its own code and amounts; it never borrows that bill.
  const order = payment ?? orders[0];
  const cur = order.currency;
  const num = (v: number | string | null | undefined) => Number(v ?? 0);
  const code = payment ? paymentCode(payment.id) : orderCode(order.id);
  const sum = (pick: (o: ReceiptOrder) => number) => orders.reduce((n, o) => n + pick(o), 0);
  const discount = sum(o => num(o.discount));
  const service = payment ? 0 : sum(o => num(o.forgiveness?.previous_service_fee ?? (num(o.service_fee) + num(o.return_components?.service_fee))));
  const tip = payment ? num(payment.tip) : sum(o => num(o.forgiveness?.previous_tip ?? (num(o.tip) + num(o.return_components?.tip))));
  // What the food came to before any discount: the order's original total,
  // without its service and tip, plus every discount. Read as subtotal +
  // discount, a staff discount (which lowers the total, not the subtotal)
  // printed "subtotal MX$120, discount MX$20, total MX$80" for a MX$100
  // order (journey B, finding 3). For a discount taken at checkout the two
  // agree.
  const gross = payment ? sum(o => num(o.subtotal)) + discount : sum(o =>
    num(o.forgiveness?.previous_total ?? (num(o.total) + num(o.return_components?.total)))
    - num(o.forgiveness?.previous_service_fee ?? (num(o.service_fee) + num(o.return_components?.service_fee)))
    - num(o.forgiveness?.previous_tip ?? (num(o.tip) + num(o.return_components?.tip)))
    + num(o.discount));
  const paid = payment ? num(payment.amount) - num(payment.return_components?.total) : sum(o => num(o.total));
  const forgiven = sum(o => num(o.forgiveness?.forgiven));
  const original = sum(o => receiptCents(o.forgiveness?.previous_total ?? o.total)) / 100;
  const returnRows = receiptReturnRows(payment ? [{ ...payment, total: paid }] : orders, t);
  const totalLabel = t(returnRows.length ? "receipt.retained" : forgiven > 0 || payment ? "receipt.paid" : "totals.total");

  // Parts already include old gratuities. Show their principal once and the
  // receipt's full tip once; adding that tip to the frozen parts counts it twice.
  const lines: ReceiptLine[] = payment ? [{ label: t("receipt.parts", { parts: payment.slots.map(n => n + 1).join(", ") }),
    qty: null, name: t("receipt.parts", { parts: payment.slots.map(n => n + 1).join(", ") }), unit: null,
    amount: num(payment.amount) - tip }] : orders.flatMap(o =>
    (o.items ?? []).map(item => ({
      label: `${item.qty}× ${item.name}`,
      qty: item.qty as number | null,
      name: item.name as string,
      unit: lineUnitPrice(item) as number | null,
      amount: lineUnitPrice(item) * item.qty,
    })),
  );

  // Amounts are pre-formatted here so the discount reads the way it does on
  // the phone — "−MX$5.00", a real minus sign in front of a positive number,
  // not Intl's hyphenated negative. A receipt that formats money differently
  // from the screen it is confirming looks like it came from somewhere else.
  const rows: [string, string][] = [];
  if (discount > 0) {
    rows.push([t("totals.subtotal"), formatMoney(gross, cur)]);
    rows.push([t("totals.discount"), `−${formatMoney(discount, cur)}`]);
  }
  if (service > 0) rows.push([t("receipt.service"), formatMoney(service, cur)]);
  if (tip > 0) rows.push([t("totals.tip"), formatMoney(tip, cur)]);
  if (forgiven > 0) {
    rows.push([t("receipt.originalBill"), formatMoney(original, cur)]);
    rows.push([t("receipt.forgiven"), `−${formatMoney(forgiven, cur)}`]);
  }

  rows.push(...returnRows);

  // Stamped in the restaurant's own time, not the server's. Left to the
  // server, a receipt for an eight o'clock dinner in Mexico City comes out of
  // a UTC host saying two in the morning the next day — and the one thing a
  // receipt has to get right is when it happened.
  const date = (value: Date): string => value.toLocaleString(place.locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: place.timeZone,
  });

  const sessionId = payment ? null : orders[0].session_id;
  const saleType = order.table_label ? t("saleTicket.dineIn", { label: order.table_label }) : t("saleTicket.counterSale");
  return { code, sessionCode: sessionId ? sessionCode(sessionId) : null, saleType,
    orderedAt: date(new Date(order.created_at)), printedAt: date(printedAt),
    cur, lines, rows, totalLabel, paid,
    payMethod: payment ? null : orders[0]?.pay_method ?? null, vatParts: saleVatParts(orders, payment) };
}

export function buildReceipt(
  orders: ReceiptOrder[],
  place: {
    name: string;
    /** IANA zone the restaurant keeps its clock in. */
    timeZone: string;
    /** The language the diner was reading the app in when they asked. */
    locale: string;
    /** The ticket's legal header (razón social, address, RFC…), as `ticketHeaderLines` gives it. */
    header?: string[];
    facturaUrl?: string;
  },
  t: (key: string, vars?: Record<string, string | number>) => string,
  payment?: SlotReceiptPayment,
  printedAt?: Date,
): Receipt {
  const model = receiptModel(orders, place, t, payment, printedAt);
  const { code, saleType, cur, lines, rows, totalLabel, paid, vatParts } = model;
  const heading = t("saleTicket.heading");
  const details: [string, string][] = [[t("saleTicket.folio"), code]];
  if (model.sessionCode) details.push([t("saleTicket.sessionId"), model.sessionCode]);
  details.push([t("saleTicket.orderedAt"), model.orderedAt], [t("saleTicket.printedAt"), model.printedAt]);
  const total = formatTicketTotal(paid, cur);
  // "IVA 16% incluido", as the 80 mm ticket prints it under the total.
  const vatLines = (vatParts ?? []).flatMap(part => {
    const vat = includedVat(part.base, part.rate);
    return vat === null ? [] : [[t("saleTicket.vatIncluded", { rate: part.rate }), formatMoney(vat, cur)] as const];
  });
  const loyaltyLines = loyaltyReceiptLines(payment ? [payment, ...orders] : orders, t);
  const text = mailText([
    place.name,
    ...(place.header ?? []),
    heading,
    saleType,
    ...details.map(([label, value]) => `${label}  ${value}`),
    "",
    ...lines.map(l => `${l.label}  ${formatMoney(l.amount, cur)}`),
    "",
    ...rows.map(([label, amount]) => `${label}  ${amount}`),
    `${totalLabel}  ${total}`,
    ...vatLines.map(([label, amount]) => `${label}  ${amount}`),
    "",
    ...loyaltyLines,
    t("receipt.footer"),
    "",
    t("receipt.notFiscal"),
    ...(place.facturaUrl ? ["", t("factura.title"), place.facturaUrl] : []),
  ]);

  // The email looks like the paper (owner, 2026-12-04): a narrow white slip
  // in a typewriter face, centred header, dashed rules — the 80 mm ticket's
  // shape, with that ticket attached as a PDF. Mail clients drop <style>, so
  // every rule is inline.
  const MUTED = "color:#70707a";
  const rule = `<div style="border-top:1px dashed #111113;margin:10px 0;height:0;line-height:0;font-size:0">&nbsp;</div>`;
  const cell = "padding:2px 0;vertical-align:top";
  const html = `
<div style="background:#f4f4f5;padding:24px 8px;margin:0">
<div style="font-family:'Courier New',Courier,ui-monospace,monospace;max-width:320px;margin:0 auto;background:#ffffff;color:#111113;padding:20px 16px;border:1px solid #e6e6e9;font-size:13px;line-height:1.45">
  <h1 style="font-size:17px;margin:0;text-align:center;font-family:inherit;font-weight:700">${esc(place.name)}</h1>
  ${(place.header ?? []).map(line => `<p style="margin:2px 0 0;text-align:center;font-size:12px;overflow-wrap:anywhere">${esc(line)}</p>`).join("")}
  ${rule}
  <p style="margin:0;text-align:center;font-weight:700">${esc(heading)}</p>
  <p style="margin:0;text-align:center;overflow-wrap:anywhere">${esc(saleType)}</p>
  <table role="presentation" style="width:100%;border-collapse:collapse;font-family:inherit;font-size:12px">
    ${details.map(([label, value]) => `<tr><td style="${cell}">${esc(label)}</td><td style="${cell};text-align:right;padding-left:8px">${esc(value)}</td></tr>`).join("")}
  </table>
  ${rule}
  <table role="presentation" style="width:100%;border-collapse:collapse;font-family:inherit;font-size:13px">
    ${lines.map(l => `<tr><td style="${cell}">${esc(l.label)}</td><td style="${cell};text-align:right;white-space:nowrap;padding-left:8px">${esc(formatMoney(l.amount, cur))}</td></tr>`).join("")}
  </table>
  ${rule}
  <table role="presentation" style="width:100%;border-collapse:collapse;font-family:inherit;font-size:13px">
    ${rows.map(([label, amount]) => `<tr><td style="${cell};${MUTED}">${esc(label)}</td><td style="${cell};text-align:right;white-space:nowrap;${MUTED}">${esc(amount)}</td></tr>`).join("")}
    <tr><td style="padding:6px 0 0;font-weight:700;font-size:15px">${esc(totalLabel)}</td><td style="padding:6px 0 0;text-align:right;font-weight:700;font-size:15px;white-space:nowrap">${esc(total)}</td></tr>
    ${vatLines.map(([label, amount]) => `<tr><td style="${cell};font-size:12px;${MUTED}">${esc(label)}</td><td style="${cell};text-align:right;font-size:12px;white-space:nowrap;${MUTED}">${esc(amount)}</td></tr>`).join("")}
  </table>
  ${loyaltyLines.length ? `${rule}${loyaltyLines.map(line => `<p style="margin:0;text-align:center;overflow-wrap:anywhere">${esc(line)}</p>`).join("")}` : ""}
  ${rule}
  <p data-receipt-footer style="margin:0;text-align:center;font-size:12px;${MUTED}">${esc(t("receipt.footer"))}</p>
  <p style="margin:8px 0 0;text-align:center;font-size:11px;${MUTED}">${esc(t("receipt.notFiscal"))}</p>
  ${place.facturaUrl ? `<p style="margin:8px 0 0;text-align:center"><a href="${esc(place.facturaUrl)}">${esc(t("factura.title"))}</a></p>\n  ` : ""}<!--receipt-end-->
</div>
</div>`.trim();

  return { subject: t("receipt.subject", { restaurant: place.name, code }), text, html };
}
