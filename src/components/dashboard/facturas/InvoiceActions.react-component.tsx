"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { useLocale, useT } from "@/lib/i18n/context";
import { SEP } from "@/lib/separator";
import { dateLocale, formatTicketTotal } from "@/lib/format";
import type { CfdiFileKind } from "@/lib/facturas/files";
import type { InvoiceCandidate } from "@/lib/facturas/match";
import type { InvoiceStatus } from "@/lib/facturas/reads";

interface Props {
  requestId: string;
  status: InvoiceStatus;
  files: CfdiFileKind[];
  hasOrders: boolean;
  candidates: InvoiceCandidate[];
  /** The search that found the candidates: the server finds them again by it. */
  codes: string;
  zone: string;
}

export default function InvoiceActions({ requestId, status, files, hasOrders, candidates, codes, zone }: Props) {
  const t = useT();
  const { locale } = useLocale();
  const date = new Intl.DateTimeFormat(dateLocale(locale), { timeZone: zone, dateStyle: "medium", timeStyle: "short" });
  const router = useRouter();
  const [sending, setSending] = useState(false);
  const [refreshing, refresh] = useTransition();
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const busy = sending || refreshing;
  const open = status === "new" || status === "in_progress";
  const ready = files.includes("pdf") && files.includes("xml") && hasOrders;

  async function submit(path: string, body: BodyInit, type = "application/json"): Promise<void> {
    if (busy) return;
    setSending(true);
    setFeedback(null);
    try {
      const response = await fetch(`/api/facturas/staff/${path}`, {
        method: "POST", headers: { "Content-Type": type }, body,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const text = response.status === 413 ? t("facturasStaff.errors.fileTooLarge") : data?.error;
        setFeedback({ error: true, text: typeof text === "string" ? text : t("apiErr.generic") });
      } else {
        setFeedback({ error: false, text: t("facturasStaff.saved") });
      }
      refresh(() => router.refresh());
    } catch {
      setFeedback({ error: true, text: t("apiErr.generic") });
    } finally {
      setSending(false);
    }
  }

  function transition(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void submit("transition", JSON.stringify({
      requestId, to: data.get("to"), reason: data.get("reason"), cfdiUuid: data.get("cfdiUuid"),
    }));
  }

  function match(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const refs = new FormData(event.currentTarget).getAll("ref");
    if (!refs.length || refs.length > 50) {
      setFeedback({ error: true, text: t("facturasStaff.selectOrders") });
      return;
    }
    void submit("match", JSON.stringify({ requestId, codes, refs }));
  }

  function upload(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const kind = data.get("kind");
    const file = data.get("file");
    if (file instanceof File && (kind === "pdf" || kind === "xml")) {
      void submit(`files?request=${requestId}&kind=${kind}`, file, "application/octet-stream");
    }
  }

  return <>
    {open && <section className="tt-section tt-facturas-stack" aria-label={t("facturasStaff.actions")} aria-busy={busy}>
      <h2>{t("facturasStaff.actions")}</h2>
      {status === "new" && <form onSubmit={transition}>
        <input type="hidden" name="to" value="in_progress" />
        <button className="tt-btn tt-btn-primary" type="submit" disabled={busy}>{t("facturasStaff.start")}</button>
      </form>}
      {!hasOrders && candidates.length > 0 && <form onSubmit={match} className="tt-facturas-stack">
        <fieldset className="tt-facturas-checklist" disabled={busy}>
          <legend>{t("facturasStaff.selectOrders")}</legend>
          {candidates.map(order => <label key={order.ref} className="tt-facturas-choice">
            <input type="checkbox" name="ref" value={order.ref} />
            <span>{order.code}{SEP}{formatTicketTotal(order.total, order.currency)}<br />
              {date.format(new Date(order.soldAt))}</span>
          </label>)}
        </fieldset>
        <button className="tt-btn tt-btn-outline" type="submit" disabled={busy}>{t("facturasStaff.match")}</button>
      </form>}
      {status === "in_progress" && <>
        {(["pdf", "xml"] as const).map(kind => files.includes(kind)
          ? <p key={kind}>{t(`facturasStaff.uploaded.${kind}`)}</p>
          : <form key={kind} onSubmit={upload} className="tt-facturas-stack">
            <input type="hidden" name="kind" value={kind} />
            <label className="tt-field">
              <span className="tt-mod-label">{t(`facturasStaff.file.${kind}`)}</span>
              <input type="file" className="tt-input" name="file"
                accept={kind === "pdf" ? ".pdf,application/pdf" : ".xml,application/xml,text/xml"} required disabled={busy} />
            </label>
            <button className="tt-btn tt-btn-outline" type="submit" disabled={busy}>{t(`facturasStaff.upload.${kind}`)}</button>
          </form>)}
        {ready ? <form onSubmit={transition} className="tt-facturas-stack">
          <input type="hidden" name="to" value="issued" />
          <label className="tt-field">
            <span className="tt-mod-label">{t("facturasStaff.uuid")}</span>
            <input className="tt-input" name="cfdiUuid" required maxLength={36} minLength={36}
              pattern="[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}" disabled={busy} />
          </label>
          <button className="tt-btn tt-btn-primary" type="submit" disabled={busy}>{t("facturasStaff.issue")}</button>
        </form> : <p className="tt-muted">{t("facturasStaff.issueRequirements")}</p>}
      </>}
      <form onSubmit={transition} className="tt-facturas-stack">
        <input type="hidden" name="to" value="rejected" />
        <label className="tt-field">
          <span className="tt-mod-label">{t("facturasStaff.reason")}</span>
          <textarea className="tt-input" name="reason" rows={3} required minLength={3} maxLength={500} disabled={busy} />
        </label>
        <button className="tt-btn tt-btn-danger" type="submit" disabled={busy}>{t("facturasStaff.reject")}</button>
      </form>
      {feedback && <p className={feedback.error ? "tt-field-error" : undefined} role={feedback.error ? "alert" : "status"}>
        {feedback.text}
      </p>}
    </section>}
    {!open && feedback && <p role="status">{feedback.text}</p>}
  </>;
}
