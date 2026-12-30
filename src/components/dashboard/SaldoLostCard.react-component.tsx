"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import SaldoCardRequests from "@/components/dashboard/SaldoCardRequests.react-component";
import SaldoLostCardDialog, { type SaldoLostCardStep } from "@/components/dashboard/SaldoLostCardDialog.react-component";
import { dateLocale, formatMoney } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n/context";
import type { SaldoCardRequest, SaldoLostAccount, SaldoProof } from "@/lib/saldo/card-request-view";
import { SEP } from "@/lib/separator";

interface SaldoLostCardProps {
  requests: SaldoCardRequest[];
  /** The only owner or manager here: approves their own requests. */
  alone: boolean;
  timeZone: string;
}

const PROOFS: SaldoProof[] = ["folio", "terminal", "code"];

/** A lost card: find its balance, freeze it, and ask a second person for what comes next. */
export default function SaldoLostCard({ requests, alone, timeZone }: SaldoLostCardProps) {
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const [proof, setProof] = useState<SaldoProof>("folio");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [account, setAccount] = useState<SaldoLostAccount | null>(null);
  const [step, setStep] = useState<SaldoLostCardStep | null>(null);

  const money = (cents: number): string => formatMoney(cents / 100, "MXN");
  const when = (iso: string): string => new Date(iso).toLocaleString(dateLocale(locale),
    { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone });

  async function find(): Promise<void> {
    setBusy(true);
    setProblem(null);
    setAccount(null);
    try {
      const res = await fetch("/api/saldo/card/find", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proof, value }) });
      const body = await res.json();
      if (res.ok) setAccount(body);
      else setProblem(body.error ?? t("done.networkError"));
    } catch {
      setProblem(t("done.networkError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tt-section">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("saldoLost.title")}</h3>
        <span className="tt-muted tt-text-12">{t("saldoLost.intro")}</span>
      </div>
      <SaldoCardRequests requests={requests} alone={alone} when={when} />
      <form className="tt-saldo-spend" onSubmit={e => { e.preventDefault(); if (value.trim()) void find(); }}>
        <label className="tt-field" htmlFor="saldo-lost-proof">
          {t("saldoLost.proof")}
          <select id="saldo-lost-proof" className="tt-input" value={proof}
            onChange={e => { setProof(PROOFS.find(p => p === e.target.value) ?? "folio"); setAccount(null); setProblem(null); }}>
            {PROOFS.map(p => <option key={p} value={p}>{t(`saldoLost.proofs.${p}`)}</option>)}
          </select>
        </label>
        <div className="tt-stamp-type-row">
          <input className="tt-input" aria-label={t(`saldoLost.proofs.${proof}`)} placeholder={t(`saldoLost.proofs.${proof}`)}
            inputMode={proof === "folio" ? "numeric" : undefined} autoComplete="off" spellCheck={false}
            value={value} onChange={e => setValue(e.target.value)} />
          <button type="submit" className="tt-btn tt-btn-outline" disabled={busy || !value.trim()}>{t("saldoRefund.look")}</button>
        </div>
        {problem && <p role="alert" className="tt-field-error">{problem}</p>}
      </form>
      {account && (
        <div className="tt-bill-row tt-bill-approval tt-mt-3">
          <div className="tt-bill-main">
            <strong className="tt-bill-name">
              {t("saldoRefund.balance", { amount: money(account.availableCents) })}{SEP}{t(account.frozen ? "saldoLost.frozen" : "saldoLost.active")}
            </strong>
            <span className="tt-muted tt-bill-sub">
              {account.topup && t("saldoLost.topup", { folio: String(account.topup.folio), amount: money(account.topup.amountCents), when: when(account.topup.createdAt) })}
              {account.waiting && `${account.topup ? SEP : ""}${t("saldoLost.waiting")}`}
              {account.frozen && !account.topup && !account.waiting && t("saldoLost.needsReceipt")}
            </span>
          </div>
          <div className="tt-bill-actions-row">
            {!account.frozen && (
              <button type="button" className="tt-btn tt-btn-danger tt-btn-sm" onClick={() => setStep("freeze")}>{t("saldoLost.freeze")}</button>
            )}
            {account.frozen && !account.waiting && account.topup && (
              <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" onClick={() => setStep("reissue")}>{t("saldoLost.reissue")}</button>
            )}
            {account.frozen && !account.waiting && (
              <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" onClick={() => setStep("unfreeze")}>{t("saldoLost.unfreeze")}</button>
            )}
          </div>
        </div>
      )}
      {account && step && (
        <SaldoLostCardDialog step={step} account={account} alone={alone}
          onClose={changed => {
            setStep(null);
            if (changed) { void find(); router.refresh(); }
          }} />
      )}
    </div>
  );
}
