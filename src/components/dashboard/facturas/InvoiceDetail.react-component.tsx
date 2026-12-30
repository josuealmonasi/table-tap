import { dateLocale, formatTicketTotal } from "@/lib/format";
import { orderCode } from "@/lib/order-code";
import { messagesFor, translate, type Locale } from "@/lib/i18n";
import type { InvoiceCandidate } from "@/lib/facturas/match";
import type { readInvoiceDetail } from "@/lib/facturas/reads";
import InvoiceActions from "./InvoiceActions.react-component";

interface Props {
  detail: NonNullable<Awaited<ReturnType<typeof readInvoiceDetail>>>;
  candidates: InvoiceCandidate[];
  query: string;
  zone: string;
  page: number;
  locale: Locale;
}

export default function InvoiceDetail({ detail, candidates, query, zone, locale, page }: Props) {
  const { identity, request, files, orders, events } = detail;
  const t = (key: string): string => translate(messagesFor(locale), key);
  const date = new Intl.DateTimeFormat(dateLocale(locale), { timeZone: zone, dateStyle: "medium", timeStyle: "short" });
  const open = request.status === "new" || request.status === "in_progress";
  const fields: [string, string | null][] = [
    ["facturasStaff.received", date.format(new Date(request.created_at))],
    ["facturasStaff.source", t(`facturasStaff.sources.${request.source}`)],
    ["factura.folio", request.folio],
    ["factura.purchaseDate", request.purchase_date],
    ["factura.amount", request.amount !== null && request.currency ? formatTicketTotal(request.amount, request.currency) : null],
    ["facturasStaff.uuid", request.cfdi_uuid],
    ["facturasStaff.issuedAt", request.issued_at ? date.format(new Date(request.issued_at)) : null],
    ["facturasStaff.reason", request.rejection_reason],
  ];
  const fiscal: [string, string | null][] = identity ? [
    ["factura.rfc", identity.rfc],
    ["factura.legalName", identity.legal_name],
    ["factura.fiscalCp", identity.fiscal_cp],
    ["factura.regimen", identity.regimen],
    ["factura.uso", identity.uso_cfdi],
    ["factura.email", identity.email],
  ] : [];

  return <>
    <section className="tt-section tt-facturas-stack">
      <h2>{t("facturasStaff.request")}</h2>
      <div className="tt-facturas-controls">
        <span className="tt-badge">{t(`facturasStaff.statuses.${request.status}`)}</span>
        {request.needs_review && <span className="tt-badge tt-badge-gold">{t("facturasStaff.needsReview")}</span>}
      </div>
      <dl className="tt-facturas-data">
        {fields.map(([key, value]) => value !== null && <div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>)}
      </dl>
    </section>
    <section className="tt-section tt-facturas-stack">
      <h2>{t("facturasStaff.fiscalData")}</h2>
      {identity ? <dl className="tt-facturas-data">
        {fiscal.map(([key, value]) => value !== null && <div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>)}
      </dl> : <p className="tt-muted">{t("facturasStaff.fiscalUnavailable")}</p>}
    </section>
    <section className="tt-section tt-facturas-stack">
      <h2>{t("facturasStaff.orders")}</h2>
      {orders.length ? <ul className="tt-facturas-list">
        {orders.map(order => <li key={order.id} className="tt-facturas-controls">
          <strong>{orderCode(order.id)}</strong>
          <span>{formatTicketTotal(order.total, order.currency)}</span>
          <time dateTime={order.offline_at ?? order.created_at}>
            {date.format(new Date(order.offline_at ?? order.created_at))}
          </time>
        </li>)}
      </ul> : <p className="tt-muted">{t("facturasStaff.noOrders")}</p>}
      {open && orders.length === 0 && <form className="tt-facturas-stack" method="get">
        <input type="hidden" name="request" value={request.id} />
        <input type="hidden" name="status" value={request.status} />
        <input type="hidden" name="page" value={page} />
        <label className="tt-field">
          <span className="tt-mod-label">{t("facturasStaff.searchLabel")}</span>
          <input className="tt-input" name="codes" defaultValue={query} maxLength={180} required />
        </label>
        <button className="tt-btn tt-btn-outline" type="submit">{t("facturasStaff.search")}</button>
        {query && candidates.length === 0 && <p className="tt-muted">{t("facturasStaff.noResults")}</p>}
      </form>}
    </section>
    <InvoiceActions key={request.id} requestId={request.id} status={request.status}
      files={files} hasOrders={orders.length > 0} candidates={candidates} codes={query} zone={zone} />
    <section className="tt-section tt-facturas-stack">
      <h2>{t("facturasStaff.events")}</h2>
      {events.length ? <ul className="tt-facturas-list">
        {events.map(event => {
          const actionKey = `facturasStaff.event.${event.action}`;
          const action = t(actionKey);
          const actor = event.actor === "customer" || event.actor === "system"
            ? t(`facturasStaff.${event.actor}`) : detail.actors[event.actor] ?? t("facturasStaff.team");
          return <li key={event.id} className="tt-facturas-stack tt-facturas-event">
            <strong>{action === actionKey ? t("facturasStaff.event.other") : action}</strong>
            <time dateTime={event.at}>{date.format(new Date(event.at))}</time>
            <span className="tt-muted">{actor}</span>
          </li>;
        })}
      </ul> : <p className="tt-muted">{t("facturasStaff.noEvents")}</p>}
    </section>
  </>;
}
