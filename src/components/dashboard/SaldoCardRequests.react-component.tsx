"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import CardDownload from "@/components/loyalty/CardDownload.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { badgesChanged } from "@/hooks/useBadges";
import { useT } from "@/lib/i18n/context";
import type { CardFace } from "@/lib/loyalty/face";
import type { QrGrid } from "@/lib/loyalty/qr-grid";
import type { SaldoCardRequest } from "@/lib/saldo/card-request-view";
import { SEP } from "@/lib/separator";

interface SaldoCardRequestsProps {
  requests: SaldoCardRequest[];
  /** Nobody else may approve: the only owner decides their own. */
  alone: boolean;
  when: (iso: string) => string;
}

/** Lost cards waiting for a second person, and the new card once one approves it. */
export default function SaldoCardRequests({ requests, alone, when }: SaldoCardRequestsProps) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [card, setCard] = useState<{ face: CardFace; qr: QrGrid } | null>(null);

  async function decide(requestId: string, approve: boolean): Promise<void> {
    setBusy(requestId);
    try {
      const res = await fetch("/api/saldo/card/decide", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId, approve }) });
      const body = await res.json();
      if (!res.ok) {
        toast(body.error ?? t("done.networkError"), "error");
      } else {
        if (body.face) setCard({ face: body.face, qr: body.qr });
        else {
          toast(t(approve ? "saldoLost.activeAgain" : "saldoLost.closed"));
          router.refresh();
        }
        badgesChanged();
      }
    } catch {
      // It may have gone through: the server still shows this login a new card.
      toast(t("saldoLost.decideLost"), "error");
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {requests.map(r => (
        <div key={r.id} className="tt-bill-row tt-bill-approval">
          <div className="tt-bill-main">
            <strong className="tt-bill-name">{t(`saldoLost.asks.${r.action}`)}</strong>
            <span className="tt-muted tt-bill-sub">
              {r.mine ? t(alone ? "saldoLost.mineAlone" : "saldoLost.mine") : t("saldoLost.askedBy", { who: r.askedBy ?? t("saldoLost.owner") })}
              {r.folio !== null && `${SEP}${t("saldoLost.folio", { folio: String(r.folio) })}`}{SEP}{when(r.createdAt)}
            </span>
            <span className="tt-muted tt-bill-sub tt-italic">“{r.reason}”</span>
          </div>
          <div className="tt-bill-actions-row">
            {(!r.mine || alone) && (
              <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy !== null} onClick={() => void decide(r.id, true)}>
                {t(r.approved ? "saldoLost.seeCard" : "dash.approve")}
              </button>
            )}
            {!r.approved && (
              <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" disabled={busy !== null} onClick={() => void decide(r.id, false)}>
                {t(r.mine ? "saldoLost.withdraw" : "dash.reject")}
              </button>
            )}
          </div>
        </div>
      ))}
      {card && (
        <Modal open onClose={() => { setCard(null); router.refresh(); }} maxWidth={460} title={t("saldoLost.newCard")}>
          <div className="tt-saldo-spend">
            <p>{t("saldoLost.handOver")}</p>
            <CardDownload face={card.face} qr={card.qr} />
          </div>
        </Modal>
      )}
    </>
  );
}
