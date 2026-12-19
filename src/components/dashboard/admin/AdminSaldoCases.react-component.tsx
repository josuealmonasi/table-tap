"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { dateLocale, formatMoney } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n/context";
import { SEP } from "@/lib/separator";
import type { SaldoStuckCase, StuckDispute, StuckOutcome } from "@/lib/saldo/stuck-cases";

interface AdminSaldoCasesProps {
  /** Null when they could not be read: said, never shown as none. */
  cases: SaldoStuckCase[] | null;
}

/** Saldo cases no rule can settle: the admin looks in Stripe and says what happened. */
export default function AdminSaldoCases({ cases }: AdminSaldoCasesProps) {
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const toast = useToast();
  const [settling, setSettling] = useState<StuckDispute | null>(null);
  const [busy, setBusy] = useState(false);
  if (cases?.length === 0) return null;

  /** The error to show, or null once done. */
  async function send(item: SaldoStuckCase, request: Record<string, string>): Promise<string | null> {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/restaurants/saldo-cases", { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.restaurant_id, caseId: item.id, ...request }) });
      if (res.ok) { router.refresh(); return null; }
      const answer = await res.json().catch(() => null) as { error?: string } | null;
      return answer?.error ?? t("apiErr.generic");
    } catch {
      return t("saldoCases.noAnswer");
    } finally {
      setBusy(false);
    }
  }

  async function retry(item: SaldoStuckCase): Promise<void> {
    const failed = await send(item, { action: "retry" });
    toast(failed ?? t("saldoCases.retried"), failed ? "error" : undefined);
  }

  return (
    <section className="tt-section" aria-label={t("saldoCases.title")}>
      <h3 className="tt-serif tt-m-0">{t("saldoCases.title")}</h3>
      {!cases ? <p className="tt-muted" role="status">{t("saldoCases.unavailable")}</p> : <>
        <p className="tt-muted tt-text-13 tt-mb-3">{t("saldoCases.hint")}</p>
        {cases.map(item => (
          <div key={item.id} className="tt-bill-row tt-saldo-case">
            <div>
              <strong>{item.restaurant}</strong>
              <p className="tt-muted tt-text-13 tt-m-0">
                {item.kind === "dispute" ? t("saldoCases.dispute", { status: item.provider_status }) : t("saldoCases.charge")}
                {SEP}{new Date(item.created_at).toLocaleDateString(dateLocale(locale), { timeZone: "America/Mexico_City", day: "numeric", month: "short", year: "numeric" })}
                {SEP}{t("saldoCases.topUp", { amount: formatMoney(item.topup_cents / 100, "MXN") })}
              </p>
              <p className="tt-muted tt-text-13 tt-m-0">{item.stripe_id}{SEP}{item.stripe_account}</p>
            </div>
            <div className="tt-bill-actions-row">
              {item.kind === "dispute"
                ? <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={busy} onClick={() => setSettling(item)}>{t("saldoCases.settle")}</button>
                : <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={busy} onClick={() => void retry(item)}>{t("saldoCases.retry")}</button>}
            </div>
          </div>
        ))}
      </>}
      {settling && <SettleDialog item={settling} busy={busy} onClose={() => setSettling(null)}
        onSend={async (action, note) => {
          const failed = await send(settling, { action, evidence: settling.evidence, note });
          if (!failed) { setSettling(null); toast(t("saldoCases.settled")); }
          return failed;
        }} />}
    </section>
  );
}

interface SettleDialogProps {
  item: StuckDispute;
  busy: boolean;
  onClose: () => void;
  onSend: (outcome: StuckOutcome, note: string) => Promise<string | null>;
}

function SettleDialog({ item, busy, onClose, onSend }: SettleDialogProps) {
  const t = useT();
  const [outcome, setOutcome] = useState<StuckOutcome | "">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pesos = (cents: number): string => formatMoney(cents / 100, "MXN");

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!outcome || busy) return;
    setError(await onSend(outcome, note.trim()));
  }

  return (
    <Modal open onClose={onClose} maxWidth={460} title={t("saldoCases.settleTitle", { name: item.restaurant })}>
      <form className="tt-prodform" onSubmit={e => void submit(e)}>
        <p className="tt-muted tt-m-0 tt-text-13 tt-wrap-anywhere">{item.stripe_id}</p>
        <dl className="tt-saldo-figures">
          <div><dt>{t("saldoCases.toppedUp")}</dt><dd>{pesos(item.topup_cents)}</dd></div>
          <div><dt>{t("saldoCases.disputed")}</dt><dd>{formatMoney(item.disputed_minor / 100, item.currency)}</dd></div>
          {item.moved.map(m => <div key={m.currency}><dt>{t("saldoCases.moved")}</dt><dd>{formatMoney(m.amount_minor / 100, m.currency)}</dd></div>)}
          <div><dt>{t("saldoCases.frozen")}</dt><dd>{pesos(item.frozen_cents)}</dd></div>
          {item.shortfall_cents > 0 && <div><dt>{t("saldoCases.short")}</dt><dd>{pesos(item.shortfall_cents)}</dd></div>}
        </dl>
        <label className="tt-field">
          <span className="tt-mod-label">{t("saldoCases.outcome")}</span>
          <select className="tt-input" value={outcome} onChange={e => setOutcome(e.target.value as StuckOutcome | "")} required>
            <option value="">{t("saldoCases.choose")}</option>
            <option value="taken">{t("saldoCases.taken")}</option>
            <option value="returned">{t("saldoCases.returned")}</option>
          </select>
        </label>
        {outcome && <p className="tt-muted tt-m-0 tt-text-13">
          {t(outcome === "taken" ? "saldoCases.takenHelp" : "saldoCases.returnedHelp", { amount: pesos(item.frozen_cents) })}
          {outcome === "taken" && item.shortfall_cents > 0 && ` ${t("saldoCases.shortHelp", { amount: pesos(item.shortfall_cents) })}`}
        </p>}
        <label className="tt-field">
          <span className="tt-mod-label">{t("saldoCases.note")}</span>
          <textarea className="tt-input" rows={3} minLength={3} maxLength={500} value={note} onChange={e => setNote(e.target.value)} required />
        </label>
        {error && <p className="tt-field-error" role="alert">{error}</p>}
        <div className="tt-prodform-actions">
          <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy || !outcome || note.trim().length < 3}>
            {busy ? t("common.saving") : t("saldoCases.settle")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
