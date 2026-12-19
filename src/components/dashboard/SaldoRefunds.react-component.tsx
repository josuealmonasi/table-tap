"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import React from "react";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { normalizeCode } from "@/lib/loyalty/code";
import { Modal } from "@/components/ui/Modal.react-component";
import { useQrCamera } from "@/hooks/useQrCamera";
import ScanButton from "@/components/ui/ScanButton.react-component";
import { codeFromScan } from "@/lib/loyalty/code";

interface Topup { fundingId: string; createdAt: string; rail: string; amountCents: number; leftCents: number; refunds: Array<{amount_cents:number;status:string}> }
interface Owed { kind: "refund"|"obligation"; id: string; fundingId: string; amountCents: number; status: "pending"|"failed"; actions: string[] }
interface ReadResult { owed: Owed[]; owedTruncated: boolean; account: null | { status:string; balance: {available_cents:number}; topups: Topup[]; truncated:boolean } }
interface SavedAttempt { key:string; body:Record<string,unknown>; label:string }
const STORAGE = "tt-saldo-refund-attempt:v1";

export default function SaldoRefunds() {
  const t = useT();
  const [typed, setTyped] = useState(""); const [data, setData] = useState<ReadResult | null>(null);
  const [lookupDone, setLookupDone] = useState(false);
  const [selected, setSelected] = useState<Topup | null>(null); const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("stripe"); const [reference, setReference] = useState("");
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [confirm, setConfirm] = useState<SavedAttempt | null>(null);
  const [saved, setSaved] = useState<SavedAttempt | null>(null);
  const busyRef = useRef(false);
  const [scanning, setScanning] = useState(false);
  const scannedCode = useRef<string | null>(null);
  const { videoRef, problem } = useQrCamera(scanning, raw => {
    scannedCode.current = codeFromScan(raw); return scannedCode.current ? "taken" : "keep-looking";
  }, () => { const scanned = scannedCode.current; scannedCode.current = null; setScanning(false); if (scanned) void read(scanned); }, t("loyalty.noCamera"));
  const read = useCallback(async (code?: string): Promise<void> => {
    setBusy(true); setError("");
    try { const response = await fetch("/api/saldo/refund/read", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(code ? {code} : {}) });
      const value = await response.json(); if (!response.ok) throw new Error(value.error ?? t("apiErr.generic"));
      setData(value as ReadResult); if (code) setTyped("");
      if (code) setLookupDone(true);
    } catch (e) { setError(e instanceof Error ? e.message : t("done.networkError")); } finally { setBusy(false); }
  }, [t]);
  useEffect(() => { try { const raw = localStorage.getItem(STORAGE); if (raw) setSaved(JSON.parse(raw) as SavedAttempt); } catch { /* Ignore invalid local state. */ } void read(); }, [read]);
  function attempt(body: Record<string,unknown>, label: string): SavedAttempt { return { key: crypto.randomUUID(), body, label }; }
  async function send(item: SavedAttempt): Promise<void> {
    if (busyRef.current) return; busyRef.current = true; setBusy(true); setError("");
    const endpoint = item.body.kind ? "/api/saldo/refund/settle" : "/api/saldo/refund";
    setSaved(item); localStorage.setItem(STORAGE, JSON.stringify(item));
    try { const response = await fetch(endpoint, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...item.body,key:item.key})});
      const value = await response.json(); if (!response.ok) {
        if (response.status < 500 && response.status !== 429) { setSaved(null); localStorage.removeItem(STORAGE); }
        throw new Error(value.error ?? t("apiErr.generic"));
      }
      if (value.status === "pending") { setSaved(item); localStorage.setItem(STORAGE,JSON.stringify(item)); }
      else { setSaved(null); localStorage.removeItem(STORAGE); setSelected(null); }
      await read(); setConfirm(null);
    } catch(e) { setError(e instanceof Error ? e.message : t("done.networkError")); }
    finally { busyRef.current = false; setBusy(false); }
  }
  const code = normalizeCode(typed);
  const amountIsValid = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount) && Number(amount) > 0;
  const amountCents = amountIsValid ? Math.round(Number(amount) * 100) : 0;
  return <section className="tt-section">
    <div className="tt-section-head"><h2 className="tt-serif tt-m-0">{t("saldoRefundScreen.title")}</h2></div>
    <form className="tt-stamp-type-row" onSubmit={e=>{e.preventDefault();if(code) void read(code);}}>
      <input className="tt-input tt-rewards-code" aria-label={t("saldoRefundScreen.code")} value={typed} onChange={e=>setTyped(e.target.value)} autoComplete="off" spellCheck={false}/>
      <button className="tt-btn tt-btn-primary tt-btn-sm" disabled={!code||busy}>{t("saldoRefundScreen.lookup")}</button>
    </form>
    <div className="tt-loyalty-actions"><ScanButton label={scanning?t("loyaltyAdmin.closeCamera"):t("loyaltyAdmin.scan")} expanded={scanning} onClick={()=>setScanning(value=>!value)}/></div>
    {scanning && (problem ? <p className="tt-muted">{problem}</p> : <video ref={videoRef} className="tt-scan-view" muted playsInline/>)}
    {saved && <div className="tt-bill-row"><span>{t("saldoRefundScreen.unanswered")}</span><button className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy} onClick={()=>void send(saved)}>{t("saldoRefundScreen.retrySame")}</button></div>}
    {error && <p role="alert" className="tt-field-error">{error}</p>}
    {!data && <p className="tt-muted tt-text-13">{busy?t("saldoRefundScreen.loading"):t("saldoRefundScreen.empty")}</p>}
    {data?.account && <div className="tt-bill-row"><strong>{t("saldoRefundScreen.balance",{amount:formatMoney(data.account.balance.available_cents/100,"MXN")})}</strong><span>{t("saldoRefundScreen.accountStatus",{status:t(data.account.status==="frozen"?"saldoRefundScreen.frozen":"saldoRefundScreen.active")})}</span></div>}
    {data?.account?.topups.map(row=><div className="tt-bill-row" key={row.fundingId}>
      <div className="tt-bill-main"><strong>{formatMoney(row.amountCents/100,"MXN")} · {t(`saldoRefundScreen.${row.rail === "stripe_checkout" ? "online" : row.rail}`)}</strong>
        <span className="tt-muted tt-bill-sub">{new Date(row.createdAt).toLocaleString()} · {t("saldoRefundScreen.left",{amount:formatMoney(row.leftCents/100,"MXN")})}</span>
        <span className="tt-muted tt-bill-sub">{t("saldoRefundScreen.refundedSoFar",{amount:formatMoney(row.refunds.reduce((sum, refund)=>sum+refund.amount_cents,0)/100,"MXN")})}</span></div>
      <button className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy||row.leftCents<=0||Boolean(saved)} onClick={()=>{setSelected(row);setAmount((row.leftCents/100).toFixed(2));setMethod(row.rail === "stripe_checkout"?"stripe":row.rail);}}>{t("saldoRefundScreen.refund")}</button>
    </div>)}
    {lookupDone && data && !data.account && <p className="tt-muted">{t("saldoRefundScreen.noCard")}</p>}
    {data?.account && data.account.topups.length===0 && <p className="tt-muted">{t("saldoRefundScreen.noTopups")}</p>}
    {data?.account?.truncated && <p className="tt-muted">{t("saldoRefundScreen.truncated")}</p>}
    <h3 className="tt-serif">{t("saldoRefundScreen.owed")}</h3>
    {data?.owed.map(row=><div className="tt-bill-row" key={`${row.kind}:${row.id}`}><div className="tt-bill-main"><strong>{formatMoney(row.amountCents/100,"MXN")}</strong>
      <span>{row.status === "pending"?t("saldoRefundScreen.stripeUnknown"):t("saldoRefundScreen.failed")}</span></div>
      {row.status === "pending" ? <span className="tt-muted">{t("saldoRefundScreen.stripeUnknown")}</span> : <div className="tt-bill-actions-row tt-flex-wrap">
        {(["retry","cash","terminal"] as const).map(action=><button key={action} className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy||Boolean(saved)} onClick={()=>{const item=attempt({kind:row.kind,id:row.id,action,...(action==="terminal"?{terminalRef:""}: {})},t(`saldoRefundScreen.${action}`));setConfirm(item);}}>{t(`saldoRefundScreen.${action}`)}</button>)}
      </div>}</div>)}
    {data?.owedTruncated && <p className="tt-muted">{t("saldoRefundScreen.owedTruncated")}</p>}
    <Modal open={selected!==null} onClose={()=>setSelected(null)} title={t("saldoRefundScreen.confirmTitle")}>
      {selected && <div className="tt-stamp-outcome">
        <label>{t("saldoRefundScreen.amount")}<input className="tt-input" inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
        <p>{t("saldoRefundScreen.method")}: {t(method==="stripe"?"saldoRefundScreen.originalCard":`saldoRefundScreen.${method}`)}</p>
        {method==="terminal"&&<label>{t("saldoRefundScreen.reference")}<input className="tt-input" value={reference} onChange={e=>setReference(e.target.value)}/></label>}
        <p className="tt-muted">{t("saldoRefundScreen.bonusNote")}</p>
        <button className="tt-btn tt-btn-primary" disabled={busy||Boolean(saved)||!amountIsValid||amountCents>selected.leftCents||(method==="terminal"&&reference.trim().length<3)} onClick={()=>{setConfirm(attempt({fundingId:selected.fundingId,amountCents,...(method==="terminal"?{terminalRef:reference}: {})},`${amount} · ${t(method==="stripe"?"saldoRefundScreen.originalCard":`saldoRefundScreen.${method}`)}`));setSelected(null);}}>{t("saldoRefundScreen.confirm",{amount})}</button>
      </div>}
    </Modal>
    <Modal open={confirm!==null} onClose={()=>setConfirm(null)} title={t("saldoRefundScreen.confirmTitle")}>
      {confirm&&<div className="tt-stamp-outcome">{confirm.body.action === "terminal" && <label>{t("saldoRefundScreen.reference")}<input className="tt-input" value={String(confirm.body.terminalRef ?? "")} onChange={e=>setConfirm({...confirm,body:{...confirm.body,terminalRef:e.target.value}})}/></label>}<p>{t("saldoRefundScreen.confirmAmount",{amount:confirm.label})}</p><p>{t("saldoRefundScreen.bonusNote")}</p>
        <div className="tt-bill-actions-row tt-flex-wrap"><button className="tt-btn tt-btn-primary" disabled={busy||(confirm.body.action==="terminal"&&String(confirm.body.terminalRef??"").trim().length<3)} onClick={()=>void send(confirm)}>{t("saldoRefundScreen.confirm")}</button><button className="tt-btn" disabled={busy} onClick={()=>setConfirm(null)}>{t("common.cancel")}</button></div></div>}
    </Modal>
  </section>;
}
