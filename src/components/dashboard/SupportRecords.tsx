"use client";

import type { ReactNode } from "react";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateLocale, formatMoney } from "@/lib/format";
import { statusMeta } from "@/lib/order-status";
import { orderCode, type OrderStatus } from "@/lib/types";
import { SEP } from "@/lib/separator";
import { minorUnits } from "@/lib/disputes/report";
import { useLogWords } from "@/hooks/useLogWords";
import type { SupportRecords as Records } from "@/lib/support-records-read";

interface SupportRecordsProps {
  records: Records;
  currency: string;
}

/** The dispute states the copy names; anything newer shows as Stripe spells it. */
const DISPUTE_STATES = ["needs_response", "under_review", "won", "lost", "warning_needs_response",
  "warning_under_review", "warning_closed", "prevented"];

/**
 * Support's read-only view (backlog 114): the newest orders, payments,
 * returns and disputes, and its own activity. No buttons — what Support may
 * change is in Solicitudes, where the server checks the limit.
 */
export default function SupportRecords({ records, currency }: SupportRecordsProps) {
  const t = useT();
  const { locale } = useLocale();
  const { describe, specifics } = useLogWords(currency);
  const when = (iso: string): string => new Date(iso).toLocaleString(dateLocale(locale), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  const list = (key: string, rows: ReactNode[]): ReactNode => (
    <div data-support-records={key}>
      <h3 className="tt-serif" style={{ margin: "var(--tt-space-4) 0 var(--tt-space-1)", fontSize: 16 }}>{t(`support.records.${key}`)}</h3>
      {rows.length ? <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>{rows}</ol>
        : <p className="tt-muted">{t("support.records.none")}</p>}
    </div>
  );
  const row = (id: string, main: string, sub: string, amount: string): ReactNode => (
    <li key={id} className="tt-bill-row">
      <div className="tt-bill-main">
        <span className="tt-bill-name">{main}</span>
        <span className="tt-muted tt-bill-sub">{sub}</span>
      </div>
      <strong style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{amount}</strong>
    </li>
  );
  const table = (label: string | null): string | null => label ? t("refunds.table", { label }) : null;
  const joined = (...parts: (string | null)[]): string => parts.filter(Boolean).join(SEP);

  return <>
    <section className="tt-section" data-support-section="records">
      <div className="tt-section-head"><h2 className="tt-serif" style={{ margin: 0 }}>{t("support.records.title")}</h2></div>
      <p className="tt-muted">{t("support.records.intro")}</p>
      {list("orders", records.orders.map(o => row(o.id,
        joined(orderCode(o.id), table(o.table_label)),
        joined(t(statusMeta(o.status as OrderStatus).labelKey),
          t(o.written_off ? "support.records.writtenOff" : o.paid ? "support.records.paid" : "support.records.unpaid"), when(o.created_at)),
        formatMoney(o.total, o.currency))))}
      {list("payments", records.payments.map(p => row(p.id,
        joined(t(`support.records.${p.method}`), p.order_id ? orderCode(p.order_id) : null),
        when(p.created_at), p.currency ? formatMoney(p.amount, p.currency) : joined(p.amount.toFixed(2), t("refunds.currencyUnknown")))))}
      {list("refunds", records.refunds.map(r => row(r.id,
        t(`returns.${r.source}`),
        joined(t(`support.records.refundStatus.${r.status}`), when(r.created_at)),
        formatMoney(r.amount, r.currency))))}
      {list("disputes", records.disputes.map(d => row(d.id,
        joined(DISPUTE_STATES.includes(d.status) ? t(`disputes.${d.status}`) : d.status, d.order_id ? orderCode(d.order_id) : null),
        when(d.provider_created_at), formatMoney(minorUnits(d.amount_minor, d.currency), d.currency))))}
    </section>
    <section className="tt-section" data-support-section="activity">
      <div className="tt-section-head"><h2 className="tt-serif" style={{ margin: 0 }}>{t("support.records.activity")}</h2></div>
      <p className="tt-muted">{t("support.records.activityIntro")}</p>
      {records.activity.length ? <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {records.activity.map(l => row(l.id, `${t(`log.entity.${l.entity}`)}${SEP}${describe(l)}`, joined(specifics(l) || null, when(l.created_at)), ""))}
      </ol> : <p className="tt-muted">{t("support.records.none")}</p>}
    </section>
  </>;
}
