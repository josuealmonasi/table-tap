"use client";

import { useEffect, useRef } from "react";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import { releaseQuote } from "@/lib/saldo/release-quote";

const RETRY_MS = 5000;

/**
 * A till reloaded while a Saldo payment was unanswered. The cart is back, and
 * may already be paid: ask the server until it says which, before anything in
 * it can be charged again. Returns whether that is still unknown.
 */
export function useSaldoRecovery(quoteId: string | null | undefined, resolved: (collected: boolean) => void): boolean {
  const t = useT();
  const toast = useToast();
  const latest = useRef({ t, toast, resolved });
  useEffect(() => { latest.current = { t, toast, resolved }; });

  useEffect(() => {
    if (!quoteId) return;
    let live = true;
    let timer: number | undefined;
    const ask = async (): Promise<void> => {
      const fate = await releaseQuote(quoteId);
      if (!live) return;
      if (fate === "unknown") { timer = window.setTimeout(() => void ask(), RETRY_MS); return; }
      const now = latest.current;
      now.resolved(fate === "settled");
      now.toast(now.t(fate === "settled" ? "saldoSpend.wasCollected" : "saldoSpend.wasNotCollected"), fate === "settled" ? undefined : "error");
    };
    void ask();
    return () => { live = false; window.clearTimeout(timer); };
  }, [quoteId]);

  return Boolean(quoteId);
}
