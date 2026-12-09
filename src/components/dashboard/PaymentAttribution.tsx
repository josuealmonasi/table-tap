"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { useLocale, useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast";
import { dateLocale, formatMoney } from "@/lib/format";
import { SEP } from "@/lib/separator";
import { orderCode } from "@/lib/order-code";
import { attributionEntriesOk, attributionEntryProblem, attributionEvidenceOk, attributionGap, overCapacity, type AttributionEntry, type AttributionRemaining } from "@/lib/payment-attribution-rules";

interface Receipt { id: string; amount: number; tip: number; currency: string | null; created_at: string }
interface Dish {
  id: string; total: number; capacity: number; currency: string; status: string; table_label: string | null;
  componentCapacity: { principal: number; tip: number; breakdown_unknown: boolean } | null;
}
interface Props { receipts: Receipt[]; timeZone: string }

export default function PaymentAttribution({ receipts, timeZone }: Props) {
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const router = useRouter();
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [orders, setOrders] = useState<Dish[]>([]);
  const [remaining, setRemaining] = useState<AttributionRemaining>({ amount: 0, tip: 0 });
  const [currency, setCurrency] = useState("");
  const [evidence, setEvidence] = useState("");
  const [breakdownUnknown, setBreakdownUnknown] = useState(false);
  const [canMarkBreakdownUnknown, setCanMarkBreakdownUnknown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, { amount: string; tip: string }>>({});
  // Require both the gross and component limits before offering an order.
  const assignable = orders.filter(o => o.capacity > 0 && o.componentCapacity);
  // A row counts once either box has something in it; an empty row is not sent.
  const rows = assignable.filter(o => o.currency === currency).flatMap(o => {
    const typed = amounts[o.id];
    if (!typed || (typed.amount.trim() === "" && typed.tip.trim() === "")) return [];
    return [{ orderId: o.id, amount: Number(typed.amount || 0), tip: Number(typed.tip || 0) }];
  });
  const problemOf = (o: Dish) => {
    const row = rows.find(r => r.orderId === o.id);
    if (!row) return null;
    const invalid = attributionEntryProblem(row);
    if (invalid) return invalid;
    if (overCapacity(row.amount, o.capacity)) return "overCapacity";
    const components = o.componentCapacity;
    if (!components || breakdownUnknown || components.breakdown_unknown) return null;
    if (overCapacity(row.tip, components.tip)) return "overTipCapacity";
    if (overCapacity(row.amount - row.tip, components.principal)) return "overPrincipalCapacity";
    return null;
  };
  const entries: AttributionEntry[] = rows;
  // SQL takes the whole remaining receipt or nothing (sweep-live 10).
  const gap = attributionGap(entries, remaining);
  const entriesOk = attributionEntriesOk(entries) && gap.amount === 0 && gap.tip === 0
    && assignable.every(o => problemOf(o) === null);
  if (!receipts.length) return null;
  async function open(p: Receipt) {
    setBusy(true);
    try {
      const res = await fetch(`/api/payment-attribution?id=${p.id}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setCanMarkBreakdownUnknown(data.canMarkBreakdownUnknown);
      setOrders(data.orders); setRemaining(data.remaining); setAmounts({}); setReceipt(p); setCurrency(p.currency ?? ""); setEvidence(""); setBreakdownUnknown(false);
    } catch { toast(t("done.networkError"), "error"); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!receipt) return;
    setBusy(true);
    try {
      const res = await fetch("/api/payment-attribution", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paymentId: receipt.id, entries, currency, evidence, breakdownUnknown }) });
      const data = await res.json();
      if (!res.ok) { toast(data.error, "error"); return; }
      setReceipt(null); router.refresh();
    } catch { toast(t("done.networkError"), "error"); }
    finally { setBusy(false); }
  }
  return <section className="tt-section">
    <h3>{t("attribution.title")}</h3><p className="tt-muted">{t("attribution.help")}</p>
    {receipts.map(p => <div key={p.id} className="tt-bill-row">
      <div className="tt-bill-main"><strong>{p.currency ? formatMoney(Number(p.amount), p.currency) : `${Number(p.amount).toFixed(2)}${SEP}${t("attribution.currencyUnknown")}`}</strong>
        <span className="tt-muted tt-bill-sub">{new Date(p.created_at).toLocaleString(dateLocale(locale), { timeZone, dateStyle: "medium", timeStyle: "short" })}&nbsp;·&nbsp;{p.id.slice(0, 8)}</span></div>
      <button className="tt-btn tt-btn-ghost tt-btn-sm" disabled={busy} onClick={() => void open(p)}>{t("attribution.assign")}</button>
    </div>)}
    <Modal open={receipt !== null} onClose={() => { if (!busy) setReceipt(null); }} title={t("attribution.title")} maxWidth={560}>
      <p>{t("attribution.amount", { amount: currency ? formatMoney(remaining.amount, currency) : remaining.amount.toFixed(2), tip: currency ? formatMoney(remaining.tip, currency) : remaining.tip.toFixed(2) })}</p>
      <p className="tt-muted">{t("attribution.help")}</p>
      <label className="tt-field">{t("attribution.currency")}
        <select className="tt-input" value={currency} onChange={e => setCurrency(e.target.value)} disabled={!!receipt?.currency}>
          <option value="">{t("attribution.chooseCurrency")}</option>
          {[...new Set([...(receipt?.currency ? [receipt.currency] : []), ...orders.map(o => o.currency)])].map(code => <option key={code} value={code}>{code}</option>)}
        </select>
      </label>
      <label className="tt-field">{t("attribution.evidence")}
        <input className="tt-input" value={evidence} maxLength={500} onChange={e => setEvidence(e.target.value)} />
      </label>
      {canMarkBreakdownUnknown && <label><input type="checkbox" checked={breakdownUnknown} onChange={e => setBreakdownUnknown(e.target.checked)} /> {t("attribution.unknownTip")}</label>}
      {assignable.filter(o => !currency || o.currency === currency).map(o => {
        const problem = problemOf(o);
        const limit = problem === "overTipCapacity" ? o.componentCapacity?.tip
          : problem === "overPrincipalCapacity" ? o.componentCapacity?.principal : o.capacity;
        return <div key={o.id} className="tt-section">
          <strong style={{ display: "block" }}>{o.table_label ?? orderCode(o.id)}&nbsp;·&nbsp;{formatMoney(Number(o.total), o.currency)}</strong>
          {o.status === "cancelled" && <p className="tt-muted">{t("attribution.cancelled")}</p>}
          <label className="tt-field" style={{ marginTop: "var(--tt-space-3)" }}>{t("attribution.inclusive")}
            <input className="tt-input" type="number" min="0" step="0.01" value={amounts[o.id]?.amount ?? ""}
              onChange={e => setAmounts(s => ({ ...s, [o.id]: { tip: s[o.id]?.tip ?? "", amount: e.target.value } }))} /></label>
          <label className="tt-field" style={{ marginTop: "var(--tt-space-3)" }}>{t("attribution.tip")}
            <input className="tt-input" type="number" min="0" step="0.01" value={amounts[o.id]?.tip ?? ""}
              onChange={e => setAmounts(s => ({ ...s, [o.id]: { amount: s[o.id]?.amount ?? "", tip: e.target.value } }))} /></label>
          {problem && <p className="tt-field-error" role="alert">{t(`attribution.problem.${problem}`, { amount: formatMoney(limit ?? 0, o.currency) })}</p>}
        </div>;
      })}
      {assignable.length > 0 && currency && entries.length === 0 && <p className="tt-muted">{t("attribution.needOne")}</p>}
      {currency && entries.length > 0 && (gap.amount !== 0 || gap.tip !== 0) && <p className="tt-field-error" role="alert">
        {t("attribution.mustTotal", {
          amount: formatMoney(remaining.amount, currency), tip: formatMoney(remaining.tip, currency),
          typed: formatMoney(remaining.amount - gap.amount / 100, currency), typedTip: formatMoney(remaining.tip - gap.tip / 100, currency) })}</p>}
      {!assignable.length && <p>{t("returns.reviewHelp")}</p>}
      <button className="tt-btn tt-btn-primary" disabled={busy || !assignable.length || !currency || !attributionEvidenceOk(evidence) || !entriesOk} onClick={() => void save()}>{t("attribution.assign")}</button>
    </Modal>
  </section>;
}
