"use client";

import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { releaseQuote } from "@/lib/saldo/release-quote";
import { spendOutcome, type SpendOutcome } from "@/lib/saldo/spend-outcome";

export interface SaldoQuoteView { quoteId: string; saldoCents: number; restCents: number; expiresAt: string }
export interface SaldoTender { method: "saldo" | "cash" | "card"; terminalRef: string }

export interface SaldoSpendInput {
  open: boolean;
  onClose: () => void;
  currency: string;
  /** What is being paid, as /api/saldo/quote takes it. A change is a new attempt. */
  scope: Record<string, unknown>;
  /** A counter sale has no bill left behind when it is refused. */
  till: boolean;
  settle: (quoteId: string, tender: SaldoTender, resent: boolean) => Promise<SpendOutcome>;
  onPaid: () => void;
  /** The quote was given back: it can no longer be collected. */
  onReleased?: () => void;
}

const GONE = ["quote", "quote_expired", "quote_cancelled", "hold", "hold_expired", "quote_stale", "order"];

/** Collect a quoted bill. The till rings its own sale instead. */
export async function collectQuote(quoteId: string, tender: SaldoTender, resent: boolean, fallback: string, skipTicketEmail?: boolean): Promise<SpendOutcome> {
  try {
    const res = await fetch("/api/saldo/collect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteId, skipTicketEmail,
        method: tender.method === "saldo" ? undefined : tender.method,
        terminalRef: tender.method === "card" ? tender.terminalRef : undefined,
      }),
    });
    return spendOutcome(res.status, await res.json(), resent, fallback);
  } catch {
    return { state: "unknown" };
  }
}

/**
 * One payment with Saldo: card, quote, then collect.
 *
 * Once a collection is sent, nothing here may close, change or start again
 * until the server says it was recorded or cannot be. Forgetting it sooner
 * would let the same food be charged twice.
 */
export function useSaldoSpend({ open, onClose, currency, scope, till, settle, onPaid, onReleased }: SaldoSpendInput) {
  const t = useT();
  const toast = useToast();
  const [code, setCode] = useState("");
  const [quote, setQuote] = useState<SaldoQuoteView | null>(null);
  const [tender, setTender] = useState<"cash" | "card">("cash");
  const [terminalRef, setTerminalRef] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  /** A collection was sent and never answered: its tender can no longer change. */
  const [unconfirmed, setUnconfirmed] = useState(false);
  const key = useRef("");
  const held = useRef<string | null>(null);
  const sent = useRef<SaldoTender | null>(null);
  const attempt = useRef(0);
  const signature = JSON.stringify(scope);

  function startOver(message = ""): void {
    attempt.current += 1;
    key.current = crypto.randomUUID();
    held.current = null;
    sent.current = null;
    setCode(""); setQuote(null); setTender("cash"); setTerminalRef("");
    setError(message); setBusy(false); setExpired(false); setUnconfirmed(false);
  }

  useEffect(() => {
    // The till empties its cart as the sale is recorded: that is not a new attempt.
    if (sent.current) return;
    if (held.current) void releaseQuote(held.current);
    startOver();
  }, [open, signature]);

  useEffect(() => {
    if (!quote) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, Date.parse(quote.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [quote]);

  async function requestQuote(): Promise<void> {
    const mine = attempt.current;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/saldo/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, code, key: key.current }),
      });
      const data = await res.json();
      if (mine !== attempt.current) {
        if (res.ok) void releaseQuote(data.quoteId);
        return;
      }
      if (!res.ok) { setError(data.error ?? t("done.networkError")); return; }
      held.current = data.quoteId;
      setQuote(data);
    } catch {
      if (mine === attempt.current) setError(t("done.networkError"));
    } finally {
      if (mine === attempt.current) setBusy(false);
    }
  }

  const terminalNotice = (restCents: number): string =>
    t(till ? "saldoSpend.terminalSale" : "saldoSpend.terminalBill", { amount: formatMoney(restCents / 100, currency) });

  async function collect(): Promise<void> {
    if (!quote) return;
    const resent = sent.current !== null;
    const paying = sent.current ?? { method: quote.restCents > 0 ? tender : "saldo" as const, terminalRef: terminalRef.trim() };
    sent.current = paying;
    setBusy(true); setError("");
    const outcome = await settle(quote.quoteId, paying, resent);
    setBusy(false);
    if (outcome.state === "unknown") {
      setUnconfirmed(true);
      setError(t("saldoSpend.unconfirmed"));
      return;
    }
    if (outcome.state === "refused") {
      sent.current = null;
      setUnconfirmed(false);
      setError(paying.method === "card" ? `${outcome.error} ${terminalNotice(quote.restCents)}` : outcome.error);
      if (outcome.refusal && GONE.includes(outcome.refusal)) setExpired(true);
      return;
    }
    toast(outcome.remainingCents === null ? t("saldoSpend.done")
      : t("saldoSpend.doneLeft", { amount: formatMoney(outcome.remainingCents / 100, currency) }));
    startOver();
    onPaid();
  }

  /** Give the quote back, then leave or scan another card. */
  async function release(then: "close" | "again"): Promise<void> {
    if (!quote) { startOver(); if (then === "close") onClose(); return; }
    const paying = sent.current;
    setBusy(true);
    const fate = await releaseQuote(quote.quoteId);
    // Collected after all: ask again for the answer that was lost.
    if (fate === "settled") { await collect(); return; }
    if (fate === "unknown" && paying) { setBusy(false); setError(t("saldoSpend.unconfirmed")); return; }
    if (fate === "released") onReleased?.();
    // A terminal charge with nothing recorded behind it is said before leaving.
    if (paying?.method === "card") { startOver(terminalNotice(quote.restCents)); return; }
    startOver();
    if (then === "close") onClose();
  }

  return { code, setCode, quote, tender, setTender, terminalRef, setTerminalRef, error, busy, expired, unconfirmed, requestQuote, collect, release };
}
