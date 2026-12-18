"use client";

import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import QrScanner from "@/components/dashboard/QrScanner.react-component";
import { codeFromScan, normalizeCode } from "@/lib/loyalty/code";
import CashChange from "@/components/dashboard/CashChange.react-component";

interface Quote { quoteId: string; totalCents: number; saldoCents: number; restCents: number; expiresAt: string }
interface Props {
  open: boolean; onClose: () => void; currency: string; restaurantId: string;
  kind: "till" | "bill"; amount: number; tipCents?: number; posRef?: string; items?: unknown[];
  tipPct?: number; tipAmount?: number;
  tableId?: string | null; orderIds?: string[]; skipTicketEmail?: boolean;
  onTillSettle?: (quoteId: string, posRef: string, method: "saldo" | "cash" | "card", terminalRef: string) => Promise<{ ok: boolean; remainingCents: number | null }>;
  onSettled?: () => void;
}

/** Shared staff flow. The card code stays in this mounted component's state. */
export default function SaldoSpendDialog(p: Props) {
  const t = useT();
  const [code, setCode] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [tender, setTender] = useState<"cash" | "card">("cash");
  const [terminalRef, setTerminalRef] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [completed, setCompleted] = useState(false);
  const quoteKey = useRef("");
  if (!quoteKey.current) quoteKey.current = crypto.randomUUID();
  const quoteRef = useRef<string | null>(null);
  const generation = useRef(0);
  const signature = JSON.stringify([p.amount, p.tipCents, p.tipPct, p.tipAmount, p.items, p.orderIds]);
  const amount = p.amount;
  const money = (cents: number) => formatMoney(cents / 100, p.currency);
  const reset = () => { setCode(""); setQuote(null); quoteRef.current = null; setError(""); setExpired(false); setRemaining(null); setCompleted(false); setBusy(false); quoteKey.current = crypto.randomUUID(); };
  async function cancel(): Promise<void> {
    generation.current += 1;
    if (quote) await fetch("/api/saldo/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoteId: quote.quoteId }) }).catch(() => {});
    reset(); p.onClose();
  }
  async function back(): Promise<void> {
    generation.current += 1;
    if (quote) await fetch("/api/saldo/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoteId: quote.quoteId }) }).catch(() => {});
    setQuote(null); quoteRef.current = null; setError(""); setExpired(false); quoteKey.current = crypto.randomUUID();
  }
  useEffect(() => {
    generation.current += 1;
    if (quoteRef.current) void fetch("/api/saldo/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoteId: quoteRef.current }) }).catch(() => {});
    if (p.open && !completed) reset();
    else if (!p.open) reset();
  // A changed cart, tip, bill scope or amount is a new attempt.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open, signature, p.posRef]);
  useEffect(() => {
    if (!p.open) return;
    const target = completed ? "saldo-done" : quote ? (quote.restCents > 0 ? "saldo-tender" : "saldo-confirm") : "saldo-card-code";
    document.getElementById(target)?.focus();
  }, [p.open, quote, completed]);
  useEffect(() => {
    if (!quote) return;
    const time = Date.parse(quote.expiresAt) - Date.now();
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, time));
    return () => window.clearTimeout(timer);
  }, [quote]);
  async function scanAgain(): Promise<void> {
    if (quote) await fetch("/api/saldo/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoteId: quote.quoteId }) }).catch(() => {});
    reset();
  }
  async function requestQuote(): Promise<void> {
    const attempt = generation.current;
    setBusy(true); setError("");
    try {
      const body = p.kind === "till"
        ? { code, key: quoteKey.current, maxCents: Math.round(amount * 100), posRef: p.posRef, items: p.items, tipPct: p.tipPct, tipAmount: p.tipAmount }
        : { code, key: quoteKey.current, maxCents: Math.round(amount * 100), tableId: p.tableId, orderIds: p.orderIds, tipCents: p.tipCents ?? 0 };
      const res = await fetch("/api/saldo/quote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? t("done.networkError")); return; }
      if (attempt !== generation.current || !p.open) {
        await fetch("/api/saldo/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoteId: data.quoteId }) }).catch(() => {});
        return;
      }
      setQuote(data as Quote);
      quoteRef.current = data.quoteId;
    } catch { setError(t("done.networkError")); } finally { setBusy(false); }
  }
  async function settle(): Promise<void> {
    if (!quote) return;
    setBusy(true); setError("");
    try {
      if (p.kind === "till") {
        const outcome = await p.onTillSettle?.(quote.quoteId, p.posRef ?? "", quote.restCents ? tender : "saldo", terminalRef);
        if (!outcome?.ok) { setError(`${t("done.networkError")}${tender === "card" ? ` ${t("saldoSpend.terminalPartial", { amount: money(quote.restCents) })}` : ""}`); return; }
        setRemaining(outcome.remainingCents); setCompleted(true);
      } else {
        const res = await fetch("/api/saldo/collect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoteId: quote.quoteId, method: quote.restCents ? tender : undefined, terminalRef: tender === "card" ? terminalRef : undefined, skipTicketEmail: p.skipTicketEmail }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(`${data.error ?? t("done.networkError")}${tender === "card" ? ` ${t("saldoSpend.terminalPartial", { amount: money(quote.restCents) })}` : ""}`);
          if (["quote", "quote_expired", "quote_cancelled", "hold_expired"].includes(data.refusal)) setExpired(true);
          return;
        }
        setRemaining(Number.isSafeInteger(data.remainingCents) ? data.remainingCents as number : null); setCompleted(true);
        p.onSettled?.();
      }
      setQuote(null); quoteRef.current = null;
    } catch { setError(t("done.networkError")); } finally { setBusy(false); }
  }
  return <Modal open={p.open} onClose={() => { if (!busy) void (quote ? back() : cancel()); }} maxWidth={460} title={t("saldoSpend.title")}>
    <h3 className="tt-serif tt-mt-0">{t("saldoSpend.title")}</h3>
    {completed ? <><p role="status">{remaining !== null ? <>{t("saldoSpend.remaining")}: <strong>{money(remaining)}</strong></> : t("saldoSpend.remainingUnknown")}</p><div className="tt-bill-actions"><button id="saldo-done" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" onClick={() => { reset(); p.onClose(); }}>{t("menu.done")}</button></div></> : !quote ? <>
      <label className="tt-field" htmlFor="saldo-card-code">{t("saldoSpend.code")}
        <input id="saldo-card-code" autoComplete="off" spellCheck={false} value={code} onChange={e => setCode(normalizeCode(e.target.value) ?? e.target.value)} />
      </label>
      <QrScanner label={t("loyaltyAdmin.scan")} title={t("saldoSpend.title")} hint={t("loyaltyAdmin.scanning")}
        noCamera={t("loyalty.noCamera")} onRead={raw => { const scanned = codeFromScan(raw); if (!scanned) return "keep-looking"; setCode(scanned); return "taken"; }} />
      <p className="tt-muted">{t("saldoSpend.expires")}</p>
      {error && <p role="alert" className="tt-field-error">{error}</p>}
      {expired && <button type="button" className="tt-btn tt-btn-ghost tt-btn-lg tt-w-full" onClick={() => void scanAgain()}>{t("saldoSpend.scanAgain")}</button>}
      <div className="tt-bill-actions"><button className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" disabled={busy || !code.trim()} onClick={() => void requestQuote()}>{busy ? t("common.loading") : t("saldoSpend.quote")}</button></div>
    </> : <>
      <p>{t("saldoSpend.pays")}: <strong>{money(quote.saldoCents)}</strong></p>
      <p>{t("saldoSpend.left")}: <strong>{money(quote.restCents)}</strong></p>
      <p className="tt-muted">{t("saldoSpend.expires")}</p>
      {quote.restCents > 0 && <>
        <label className="tt-field" htmlFor="saldo-tender">{t("saldoSpend.tender")}
          <select id="saldo-tender" value={tender} onChange={e => setTender(e.target.value as "cash" | "card")}><option value="cash">{t("till.cash")}</option><option value="card">{t("till.card")}</option></select>
        </label>
        {tender === "card" && <><p className="tt-muted">{t("saldoSpend.terminalInstruction", { amount: money(quote.restCents) })}</p><label className="tt-field" htmlFor="saldo-terminal-ref">{t("pos.terminalRef")}<input id="saldo-terminal-ref" value={terminalRef} onChange={e => setTerminalRef(e.target.value)} /></label></>}
        {tender === "cash" && <CashChange amount={quote.restCents / 100} currency={p.currency} />}
      </>}
      {error && <p role="alert" className="tt-field-error">{error}</p>}
      {expired && <button type="button" className="tt-btn tt-btn-ghost tt-btn-lg tt-w-full" onClick={() => void scanAgain()}>{t("saldoSpend.scanAgain")}</button>}
      {expired && tender === "card" && <p role="alert" className="tt-field-error">{t("saldoSpend.terminalPartial", { amount: money(quote.restCents) })}</p>}
      <button type="button" className="tt-btn tt-btn-ghost tt-btn-lg tt-w-full tt-mt-2" disabled={busy} onClick={() => void back()}>{t("saldoSpend.back")}</button>
      <div className="tt-bill-actions"><button id="saldo-confirm" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" disabled={busy || expired || (tender === "card" && quote.restCents > 0 && !terminalRef.trim())} onClick={() => void settle()}>{busy ? t("common.loading") : t("saldoSpend.confirm")}</button><button className="tt-btn tt-btn-ghost tt-btn-lg tt-w-full tt-mt-2" disabled={busy} onClick={() => void cancel()}>{t("menu.cancel")}</button></div>
    </>}
  </Modal>;
}
