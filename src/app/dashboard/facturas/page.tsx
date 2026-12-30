import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import InvoiceDetail from "@/components/dashboard/facturas/InvoiceDetail.react-component";
import { currentUser } from "@/lib/current-user";
import { FACTURAS_PATH } from "@/lib/facturas-access";
import { invoiceCandidates } from "@/lib/facturas/match";
import { readInvoiceDetail, readInvoiceInbox, STATUSES } from "@/lib/facturas/reads";
import { actingFacturasStaff, facturasStaffLimited } from "@/lib/facturas/staff";
import { dateLocale } from "@/lib/format";
import { messagesFor, translate } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n/server";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { SEP } from "@/lib/separator";
import { canonicalUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function FacturasPage({ searchParams }: Props) {
  if (!await currentUser()) redirect(`/login?next=${encodeURIComponent(FACTURAS_PATH)}`);
  const staff = await actingFacturasStaff();
  if (!staff) notFound();

  const params = await searchParams;
  const status = STATUSES.find(value => value === params.status) ?? "new";
  const page = typeof params.page === "string" && /^\d{1,5}$/.test(params.page) ? Math.max(1, Number(params.page)) : 1;
  const requestId = canonicalUuid(params.request);
  const locale = await getLocale();
  const t = (key: string): string => translate(messagesFor(locale), key);
  const zone = staff.restaurant.timezone ?? DEFAULT_TIME_ZONE;
  const date = new Intl.DateTimeFormat(dateLocale(locale), { timeZone: zone, dateStyle: "medium", timeStyle: "short" });
  const inboxUrl = `${FACTURAS_PATH}?status=${status}`;
  const pageUrl = `${inboxUrl}&page=${page}`;
  const limited = requestId !== null && await facturasStaffLimited(staff, "detail");
  const inbox = requestId ? null : await readInvoiceInbox(staff, status, page);
  const detail = requestId && !limited ? await readInvoiceDetail(staff, requestId) : null;
  if (params.request !== undefined && !detail && !limited) notFound();

  const canSearch = detail && detail.orders.length === 0
    && (detail.request.status === "new" || detail.request.status === "in_progress");
  const query = canSearch
    ? (typeof params.codes === "string" ? params.codes : detail.request.folio ?? "").trim().slice(0, 180)
    : "";
  const candidates = detail && query ? await invoiceCandidates(staff, detail.request.id, query) : [];

  return <div className="tt-dash">
    <div className="tt-facturas-shell">
      <header className="tt-dash-head">
        <h1>{t("facturasStaff.title")}</h1>
        <a className="tt-btn tt-btn-outline" href="/api/facturas/staff/export" download>
          {t("facturasStaff.export")}
        </a>
      </header>
      {limited ? <>
        <Link className="tt-btn tt-btn-outline" href={pageUrl} prefetch={false}>{t("facturasStaff.back")}</Link>
        <p role="alert">{t("apiErr.tooManyRequests")}</p>
      </> : detail ? <>
        <Link className="tt-btn tt-btn-outline" href={pageUrl} prefetch={false}>{t("facturasStaff.back")}</Link>
        <InvoiceDetail detail={detail} candidates={candidates} query={query} zone={zone} locale={locale} page={page} />
      </> : inbox && <>
        <nav className="tt-facturas-controls" aria-label={t("facturasStaff.filter")}>
          {STATUSES.map(value => <Link key={value} href={`${FACTURAS_PATH}?status=${value}`} prefetch={false}
            className={`tt-btn tt-btn-sm ${value === status ? "tt-btn-primary" : "tt-btn-outline"}`}
            aria-current={value === status ? "page" : undefined}>
            {t(`facturasStaff.statuses.${value}`)}
          </Link>)}
        </nav>
        <section className="tt-section tt-facturas-stack">
          <h2 id="invoice-requests">{t("facturasStaff.inbox")}</h2>
          {staff.restaurant.factura_requests_enabled === false && <p className="tt-muted">{t("facturasStaff.intakeOff")}</p>}
          {inbox.requests.length ? <ul className="tt-facturas-list">
            {inbox.requests.map(row => <li key={row.id}>
              <Link className="tt-facturas-item" href={`${pageUrl}&request=${row.id}`} prefetch={false}>
                <span>
                  <strong>{row.folio ?? `${t(`facturasStaff.sources.${row.source}`)}${SEP}${row.id.slice(0, 8).toUpperCase()}`}</strong>
                  <time dateTime={row.created_at}>{date.format(new Date(row.created_at))}</time>
                </span>
                {row.needs_review && <span className="tt-badge tt-badge-gold">{t("facturasStaff.needsReview")}</span>}
              </Link>
            </li>)}
          </ul> : <p className="tt-muted">{t("facturasStaff.empty")}</p>}
          {(page > 1 || inbox.hasNext) && <nav className="tt-facturas-controls" aria-label={t("facturasStaff.pagination")}>
            {page > 1 && <Link className="tt-btn tt-btn-outline" href={`${inboxUrl}&page=${page - 1}`}>{t("facturasStaff.previous")}</Link>}
            {inbox.hasNext && <Link className="tt-btn tt-btn-outline" href={`${inboxUrl}&page=${page + 1}`}>{t("facturasStaff.next")}</Link>}
          </nav>}
        </section>
      </>}
    </div>
  </div>;
}
