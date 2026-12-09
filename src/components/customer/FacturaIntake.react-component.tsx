"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { FacturaFields, FacturaSkeleton, facturaStack } from "./FacturaFields.react-component";
import { validateCfdiForm } from "@/lib/cfdi-form";
import { dateLocale, formatTicketTotal } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n/context";

interface Purchase {
  restaurantName: string;
  folio: string;
  purchaseDate: string;
  total: number;
  currency: string;
  intakeOpen: boolean;
}

interface FacturaIntakeProps {
  restaurantId: string;
  ticketToken?: string;
  invalidTicket: boolean;
}

type Resolution = { purchase: Purchase } | { error: string };

async function post(path: "resolve" | "requests", body: object, lifecycle: AbortSignal) {
  const request = new AbortController();
  const cancel = () => request.abort();
  lifecycle.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 15_000);
  try {
    const response = await fetch(`/api/facturas/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: request.signal,
    });
    return { response, data: await response.json() };
  } finally {
    clearTimeout(timer);
    lifecycle.removeEventListener("abort", cancel);
  }
}

export default function FacturaIntake({ restaurantId, ticketToken, invalidTicket }: FacturaIntakeProps) {
  const t = useT();
  const { locale } = useLocale();
  const [resolved, setResolved] = useState<Resolution>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [outcome, setOutcome] = useState<"success" | "closed" | "claimed">();
  const [busy, setBusy] = useState(false);
  const submission = useRef<AbortController | null>(null);
  useEffect(() => () => submission.current?.abort(), []);

  useEffect(() => {
    if (!ticketToken) return;
    const controller = new AbortController();
    void post("resolve", { ticketToken }, controller.signal).then(({ response, data }) => {
      if (!controller.signal.aborted) {
        setResolved(response.ok ? { purchase: data } : { error: data.error ?? "" });
      }
    }).catch(() => { if (!controller.signal.aborted) setResolved({ error: "" }); });
    return () => controller.abort();
  }, [ticketToken]);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submission.current) return;
    const { body, errors: invalid } = validateCfdiForm(new FormData(event.currentTarget), { restaurantId, locale, ticketToken });
    setErrors(invalid);
    setMessage("");
    const first = Object.keys(invalid)[0];
    if (first) {
      event.currentTarget.querySelector<HTMLElement>(`#factura-${first}`)?.focus();
      return;
    }
    const controller = new AbortController();
    submission.current = controller;
    setBusy(true);
    try {
      const { response, data } = await post("requests", body, controller.signal);
      if (controller.signal.aborted) return;
      if (response.ok && data.ok) setOutcome(data.status === "claimed" ? "claimed" : "success");
      else if (response.status === 409 && data.status === "closed") setOutcome("closed");
      else setMessage(data.error ?? t("notice.generic"));
    } catch {
      if (!controller.signal.aborted) setMessage(t("notice.network"));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      submission.current = null;
    }
  }

  const loading = Boolean(ticketToken && !resolved);
  const purchase = resolved && "purchase" in resolved ? resolved.purchase : null;
  const failed = invalidTicket || (resolved && "error" in resolved);
  const state = outcome ?? (purchase?.intakeOpen === false ? "closed" : undefined);
  const date = purchase && new Intl.DateTimeFormat(dateLocale(locale), { dateStyle: "long", timeZone: "UTC" })
    .format(new Date(`${purchase.purchaseDate}T00:00:00Z`));

  return <div className="tt-landing"><section className="tt-login-card" style={{ maxWidth: 500, textAlign: "start" }}>
    <h1 className="tt-serif" style={{ marginTop: 0 }}>{t("factura.title")}</h1>
    <div aria-busy={loading} style={facturaStack}>
      {loading && <><span className="tt-sr-only" role="status">{t("factura.loading")}</span><FacturaSkeleton /></>}
      {purchase && <div style={facturaStack}>
        <h2 className="tt-serif" style={{ margin: 0, overflowWrap: "anywhere" }}>{purchase.restaurantName}</h2>
        <div><strong>{t("factura.folio")}</strong> {purchase.folio}</div>
        <div><strong>{t("factura.purchaseDate")}</strong> {date}</div>
        <div><strong>{t("factura.amount")}</strong> {formatTicketTotal(purchase.total, purchase.currency)}</div>
      </div>}
      {failed && <>
        <p className="tt-field-error" role="alert">
          {invalidTicket ? t("apiErr.facturas.invalid") : (resolved && "error" in resolved && resolved.error) || t("notice.network")}
        </p>
        <a className="tt-btn tt-btn-ghost" href={`/r/${restaurantId}/factura`}>{t("factura.manual")}</a>
      </>}
      {state && <p role="status" className={state === "closed" ? "tt-muted" : "tt-login-sent"}>
        {state === "success" ? t(ticketToken ? "factura.success" : "factura.manualSuccess") : t(`apiErr.facturas.${state}`)}
      </p>}
      {!loading && !failed && !state && <form style={facturaStack} onSubmit={submit} noValidate>
        <FacturaFields manual={!ticketToken} errors={errors} />
        {Object.keys(errors).length > 0 && <p role="alert" className="tt-field-error">{t("apiErr.facturas.invalid")}</p>}
        {message && <p role="alert" className="tt-field-error">{message}</p>}
        <button className="tt-btn tt-btn-primary" style={{ minHeight: 44 }} disabled={busy} type="submit">
          {t(busy ? "factura.sending" : "factura.submit")}
        </button>
      </form>}
    </div>
  </section></div>;
}
