"use client";

import { useRef, useState } from "react";
import { useRetryIntent } from "@/hooks/useRetryIntent";
import PendingAttempt from "@/components/ui/PendingAttempt.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { typedDecimal } from "@/lib/typed-decimal";
import { MAX_TIP_NAME, MAX_TIP_PEOPLE, splitTips, TIP_BASES, unitsFrom, type TipBasis, type TipGroup, type TipPerson, type TipSplit } from "@/lib/tip-split";

interface TipSplitDialogProps {
  group: TipGroup;
  people: TipPerson[];
  /** The days it covers, as the list shows them. */
  dates: string;
  /** The latest split of the same period: last time's people and hours are the best first guess. */
  last: TipSplit | null;
  onClose: () => void;
  onSaved: () => void;
  /** The tips, or who had shared them, moved since this was drawn. */
  onChanged: () => void;
}

interface Line { key: string; userId: string | null; name: string; role: string | null; on: boolean; typed: string }

/** Who starts ticked: the split being corrected, else last time's people, else the floor and the kitchen. */
function firstLines(people: TipPerson[], from: TipSplit | null): Line[] {
  const before = new Map((from?.shares ?? []).filter(s => s.userId).map(s => [s.userId, s]));
  const typed = (units: number | undefined): string => (units === undefined || from?.basis === "equal" ? "" : String(units / 100));
  return [
    ...people.map(p => ({
      key: p.userId, userId: p.userId, name: p.name, role: p.role,
      on: from ? before.has(p.userId) : ["waiter", "cashier", "kitchen"].includes(p.role),
      typed: typed(before.get(p.userId)?.units),
    })),
    ...(from?.shares ?? []).filter(s => !s.userId).map((s, i) => ({
      key: `last-${i}`, userId: null, name: s.name, role: null, on: true, typed: typed(s.units),
    })),
  ];
}

/** Choosing who shares these tips, and how, with each amount shown as it changes. */
export default function TipSplitDialog({ group, dates, people, last, onClose, onSaved, onChanged }: TipSplitDialogProps) {
  const t = useT();
  const toast = useToast();
  const attempt = useRetryIntent();
  const inFlight = useRef(false);
  const [basis, setBasis] = useState<TipBasis>((group.split ?? last)?.basis ?? "equal");
  const [lines, setLines] = useState<Line[]>(() => firstLines(people, group.split ?? last));
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = attempt.pending();
  const locked = busy || pending;
  const money = (cents: number) => formatMoney(cents / 100, group.pool.currency);

  const chosen = lines.filter(l => l.on);
  const units = chosen.map(l => (basis === "equal" ? 100 : unitsFrom(typedDecimal(l.typed, 2))));
  const ready = chosen.length > 0 && chosen.length <= MAX_TIP_PEOPLE && units.every(u => u !== null);
  const amounts = ready ? splitTips(group.pool.poolCents, units as number[]) : [];
  const amountOf = new Map(chosen.map((l, i) => [l.key, amounts[i]]));
  const patch = (key: string, change: Partial<Line>) => setLines(all => all.map(l => (l.key === key ? { ...l, ...change } : l)));

  function addExtra(): void {
    const name = extra.trim();
    if (!name) return;
    setLines(all => [...all, { key: `extra-${crypto.randomUUID()}`, userId: null, name, role: null, on: true, typed: "" }]);
    setExtra("");
  }

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (inFlight.current || (!ready && !pending)) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/tip-split", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: attempt.body({
          shiftIds: group.shiftIds, period: group.period, basis, poolCents: group.pool.poolCents, replaces: group.split?.id ?? null,
          shares: chosen.map((l, i) => (l.userId ? { userId: l.userId, units: units[i] } : { name: l.name, units: units[i] })),
        }),
      });
      const data = await res.json();
      if ((res.ok && data.ok) || (!res.ok && attempt.settles(res.status))) attempt.clear();
      if (!res.ok) {
        if (res.status === 409 && !attempt.pending()) { toast(data.error, "error"); onChanged(); return; }
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      toast(t("tips.saved"));
      onSaved();
    } catch {
      setError(t("done.networkError"));
    } finally {
      inFlight.current = false;
      attempt.ended();
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} maxWidth={520} title={t("tips.dialogTitle")}>
      <form className="tt-prodform" onSubmit={e => void save(e)}>
        <p className="tt-tips-pool">
          <strong>{money(group.pool.poolCents)}</strong>
          <span className="tt-muted tt-text-13">{t("tips.made", { cash: money(group.pool.cashCents), card: money(group.pool.cardCents) })}</span>
          <span className="tt-muted tt-text-13">{dates}</span>
        </p>
        {attempt.unconfirmed() && <PendingAttempt message={t("pending.tips")} busy={busy} onDiscard={() => { if (!inFlight.current) attempt.clear(); }} />}
        <fieldset className="tt-tips-people" disabled={locked}>
          <legend className="tt-mod-label">{t("tips.basis")}</legend>
          <div className="tt-tips-basis">
            {TIP_BASES.map(b => (
              <label key={b} className="tt-check">
                <input type="radio" name="tip-basis" checked={basis === b} onChange={() => setBasis(b)} />
                <span>{t(`tips.by.${b}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="tt-tips-people" disabled={locked}>
          <legend className="tt-mod-label">{t("tips.who")}</legend>
          {lines.map(l => (
            <div key={l.key} className="tt-tips-line">
              <label className="tt-check">
                <input type="checkbox" checked={l.on} onChange={e => patch(l.key, { on: e.target.checked })} />
                <span className="tt-tips-name">{l.name}{l.role && <span className="tt-muted"> {t(`tips.role.${l.role}`)}</span>}</span>
              </label>
              {basis !== "equal" && l.on && (
                <input className="tt-input tt-tips-units" inputMode="decimal" value={l.typed} placeholder="0"
                  aria-label={t(`tips.unitsOf.${basis}`, { name: l.name })} onChange={e => patch(l.key, { typed: e.target.value })} />
              )}
              <span className="tt-tips-amount">{amountOf.has(l.key) && ready ? money(amountOf.get(l.key)!) : ""}</span>
            </div>
          ))}
        </fieldset>
        <div className="tt-tips-extra">
          <input className="tt-input" disabled={locked} maxLength={MAX_TIP_NAME} value={extra} placeholder={t("tips.extraPlaceholder")} aria-label={t("tips.extra")}
            onChange={e => setExtra(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addExtra(); } }} />
          <button type="button" className="tt-btn tt-btn-ghost" disabled={locked || !extra.trim()} onClick={addExtra}>{t("tips.extraAdd")}</button>
        </div>
        <p className="tt-muted tt-text-12 tt-m-0">{t("tips.lawHint")}</p>
        {!ready && !pending && <p className="tt-muted tt-text-13 tt-m-0">{t(chosen.length === 0 ? "tips.needPeople" : `tips.need.${basis}`)}</p>}
        {error && <p className="tt-field-error" role="alert">{error}</p>}
        <div className="tt-prodform-actions">
          <button type="submit" className="tt-btn tt-btn-primary" disabled={busy || (!ready && !pending)}>
            {busy ? t("common.saving") : pending ? t("pending.sendAgain") : t("tips.save")}
          </button>
          <button type="button" className="tt-btn tt-btn-ghost" onClick={onClose}>{t("menu.cancel")}</button>
        </div>
      </form>
    </Modal>
  );
}
