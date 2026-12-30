"use client";

import { useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import type { SaldoCardAction, SaldoLostAccount } from "@/lib/saldo/card-request-view";

export type SaldoLostCardStep = "freeze" | SaldoCardAction;

interface SaldoLostCardDialogProps {
  step: SaldoLostCardStep;
  account: SaldoLostAccount;
  /** The only owner or manager: they approve it themselves. */
  alone: boolean;
  /** `changed` once the freeze or the request went through. */
  onClose: (changed: boolean) => void;
}

/** Says what the step does, and takes the reason the audit keeps. */
export default function SaldoLostCardDialog({ step, account, alone, onClose }: SaldoLostCardDialogProps) {
  const t = useT();
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** One key per wording: a resend after a lost answer is the same request. */
  const sent = useRef<{ reason: string; key: string } | null>(null);
  const trimmed = reason.trim();

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (sent.current?.reason !== trimmed) sent.current = { reason: trimmed, key: crypto.randomUUID() };
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(step === "freeze" ? "/api/saldo/card/freeze" : "/api/saldo/card/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: account.accountId, ...sent.current,
          ...(step !== "freeze" && { action: step, fundingId: account.topup?.fundingId ?? null }) }),
      });
      const body = await res.json();
      if (res.ok) {
        toast(t(step === "freeze" ? "saldoLost.frozenDone" : alone ? "saldoLost.askedAlone" : "saldoLost.askedDone"));
        onClose(true);
        return;
      }
      setProblem(body.error ?? t("done.networkError"));
    } catch {
      setProblem(t("done.networkError"));
    }
    setBusy(false);
  }

  return (
    <Modal open onClose={() => { if (!busy) onClose(false); }} maxWidth={460} title={t(`saldoLost.${step}`)}>
      <form className="tt-saldo-spend" onSubmit={e => void submit(e)}>
        <p>{t(alone ? `saldoLost.explainAlone.${step}` : `saldoLost.explain.${step}`)}</p>
        <label className="tt-field" htmlFor="saldo-lost-reason">
          {t("saldoLost.reason")}
          <textarea id="saldo-lost-reason" className="tt-input" rows={3} maxLength={500} value={reason} disabled={busy}
            onChange={e => setReason(e.target.value)} />
        </label>
        {problem && <p role="alert" className="tt-field-error">{problem}</p>}
        <button type="submit" className={`tt-btn tt-btn-lg tt-w-full ${step === "freeze" ? "tt-btn-danger" : "tt-btn-primary"}`}
          disabled={busy || trimmed.length < 3}>
          {busy ? t("common.loading") : t(step === "freeze" ? "saldoLost.freeze" : "saldoLost.ask")}
        </button>
      </form>
    </Modal>
  );
}
