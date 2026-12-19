"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast.react-component";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/context";
import { forgetRefund, recallRefund, refundStillUnknown, rememberRefund } from "@/lib/saldo/refund-request";
import type { SaldoRefundRead, SaldoRefundRequest } from "@/lib/saldo/refund-view";

interface SaldoRefunds {
  data: SaldoRefundRead | null;
  busy: boolean;
  /** Why the lists could not be read. */
  readError: string | null;
  /** Why the last refund was refused; nothing was given back. */
  refusal: string | null;
  clearRefusal: () => void;
  /** Sent with no answer: only the same request may go again. */
  unanswered: SaldoRefundRequest | null;
  look: (code?: string) => Promise<void>;
  /** True once there is an answer, or none: the window can close. False: refused. */
  send: (request: SaldoRefundRequest) => Promise<boolean>;
}

/** Reads what can be given back, and sends one refund at a time. */
export function useSaldoRefunds(restaurantId: string, userId: string): SaldoRefunds {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [data, setData] = useState<SaldoRefundRead | null>(null);
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unanswered, setUnanswered] = useState<SaldoRefundRequest | null>(null);
  const sending = useRef(false);
  /** The card on screen, kept to read it again after a refund. Never stored. */
  const card = useRef<string | undefined>(undefined);
  const latest = useRef(0);

  const look = useCallback(async (code?: string): Promise<void> => {
    if (code) card.current = code;
    const turn = ++latest.current;
    setReadError(null);
    let answer: SaldoRefundRead | null = null;
    let problem = t("done.networkError");
    try {
      const res = await fetch("/api/saldo/refund/read", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(card.current ? { code: card.current } : {}) });
      const body = await res.json() as SaldoRefundRead & { error?: string };
      if (res.ok) answer = body;
      else problem = body.error ?? problem;
    } catch { /* No answer: said below. */ }
    // Two cards read quickly: only the last one belongs on screen.
    if (turn !== latest.current) return;
    if (answer) setData(answer);
    else setReadError(problem);
  }, [t]);

  useEffect(() => {
    setUnanswered(recallRefund(restaurantId, userId));
    void look();
  }, [look, restaurantId, userId]);

  async function send(request: SaldoRefundRequest): Promise<boolean> {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    rememberRefund(restaurantId, userId, request);
    let status = 0;
    let body: { status?: string; error?: string } = {};
    try {
      const res = await fetch(request.path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body) });
      status = res.status;
      body = await res.json();
    } catch { status = 0; }
    const amount = formatMoney(request.amountCents / 100, "MXN");
    const unknown = status === 0 || refundStillUnknown(status);
    const done = status >= 200 && status < 300;
    if (unknown) {
      setUnanswered(request);
      toast(body.error ?? t("saldoRefund.noAnswer"), "error");
    } else {
      forgetRefund(restaurantId, userId);
      setUnanswered(null);
      if (!done) setRefusal(body.error ?? t("apiErr.generic"));
      else if (body.status === "succeeded" || body.status === "refunded") toast(t("saldoRefund.done", { amount }));
      else if (body.status === "failed") toast(t("saldoRefund.stripeFailed", { amount }), "error");
      else toast(t("saldoRefund.stripeWorking", { amount }));
      await look();
      router.refresh();
    }
    sending.current = false;
    setBusy(false);
    return unknown || done;
  }

  return { data, busy, readError, refusal, clearRefusal: () => setRefusal(null), unanswered, look, send };
}
