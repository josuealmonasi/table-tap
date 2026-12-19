"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/context";
import { forgetTopUp, keepReturn, topUpKey } from "@/lib/saldo/top-up-attempt";

interface TopUp {
  restaurantId: string;
  /** The card's code: sent in the body, never stored. */
  code: string;
  amountCents: number;
  termsVersion: string;
  /** The handle this page reopens the card by. */
  view?: string;
}

/** Asks for Stripe's page and goes there. Nothing is credited until Stripe says it was paid. */
export function useSaldoTopUp(onCredited: () => void): { busy: boolean; problem: string | null; pay: (topUp: TopUp) => Promise<void> } {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sending = useRef(false);

  // Back from Stripe with the browser's own button: the page returns as it was left.
  useEffect(() => {
    const shown = (e: PageTransitionEvent): void => {
      if (!e.persisted) return;
      sending.current = false;
      setBusy(false);
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  async function pay({ view, ...request }: TopUp): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    let leaving = false;
    try {
      const res = await fetch("/api/saldo/load", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...request, key: topUpKey(request.restaurantId, request.amountCents) }) });
      const answer = await res.json() as { status?: string; url?: string; error?: string };
      if (res.ok && answer.url) {
        if (view) keepReturn(view);
        leaving = true;
        window.location.assign(answer.url);
      } else if (res.ok) {
        forgetTopUp();
        onCredited();
      } else {
        // Refused for good: the next try is a new top-up. A failure of ours keeps its key.
        if (res.status < 500 && res.status !== 429) forgetTopUp();
        setProblem(answer.error ?? t("apiErr.generic"));
      }
    } catch {
      setProblem(t("done.networkError"));
    }
    if (leaving) return;
    sending.current = false;
    setBusy(false);
  }

  return { busy, problem, pay };
}
