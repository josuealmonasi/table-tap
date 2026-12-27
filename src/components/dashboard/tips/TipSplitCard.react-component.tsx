"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateLocale, formatMoney } from "@/lib/format";
import { formatDuration } from "@/lib/elapsed";
import { escapeHtml } from "@/lib/html";
import { SEP } from "@/lib/separator";
import { useSettings } from "@/hooks/useSettings";
import { isTipPeriod, splitIsStale, TIP_PERIODS, tipDates, type TipGroup, type TipPeriod, type TipPerson } from "@/lib/tip-split";
import TipSplitDialog from "./TipSplitDialog.react-component";

interface TipSplitCardProps {
  groups: TipGroup[];
  period: TipPeriod;
  people: TipPerson[];
  timeZone: string;
  restaurantName: string;
}

/** Shown before "see them all": about what a week of one shift a day fills. */
const FIRST = 5;

/** The tips to share, per shift, day, week or month: which are shared, among whom, and which still wait. */
export default function TipSplitCard({ groups, period, people, timeZone, restaurantName }: TipSplitCardProps) {
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const { save, saving } = useSettings();
  const editing = groups.find(s => s.id === open) ?? null;
  const money = (cents: number, currency: string) => formatMoney(cents / 100, currency);
  const dates = (g: TipGroup): string => tipDates(g, dateLocale(locale), timeZone);

  /** The sheet each person signs for their part. */
  function print(group: TipGroup): void {
    const w = window.open("", "_blank", "width=720,height=900");
    if (!w || !group.split) return;
    const rows = group.split.shares.map(s =>
      `<tr><td style="padding:10px 24px 10px 0">${escapeHtml(s.name)}</td><td style="text-align:right;padding-right:32px">${escapeHtml(money(s.amountCents, group.pool.currency))}</td>` +
      `<td style="border-bottom:1px solid #111113;width:220px"></td></tr>`).join("");
    w.document.write(
      `<!doctype html><title>${escapeHtml(t("tips.sheetTitle"))}</title><body style="font-family:system-ui,sans-serif;padding:28px;color:#111113">` +
      `<h1 style="margin:0;font-size:20px">${escapeHtml(t("tips.sheetTitle"))}</h1>` +
      `<p style="margin:4px 0 18px;color:#70707a">${escapeHtml(restaurantName)}${SEP}${escapeHtml(dates(group))}</p>` +
      `<table style="font-size:14px;border-collapse:collapse"><tr><th></th><th></th><th style="font-weight:400;color:#70707a;text-align:left">${escapeHtml(t("tips.signed"))}</th></tr>${rows}` +
      `<tr style="font-weight:700"><td style="padding-top:14px">${escapeHtml(t("tips.total"))}</td><td style="text-align:right;padding:14px 32px 0 0">${escapeHtml(money(group.split.poolCents, group.pool.currency))}</td><td></td></tr></table></body>`,
    );
    w.document.close();
    w.focus();
    w.print();
  }

  return (
    <div className="tt-section" id="propinas">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("tips.title")}</h3>
      </div>
      <p className="tt-muted tt-text-13 tt-mt-0">{t("tips.hint")} {t(`tips.reach.${period}`)}</p>
      <label className="tt-field tt-tips-period" htmlFor="tip-period">
        {t("tips.period")}
        <select id="tip-period" className="tt-input" value={period} disabled={saving}
          onChange={e => { if (isTipPeriod(e.target.value)) void save({ tip_period: e.target.value }, "tips.periodSaved"); }}>
          {TIP_PERIODS.map(p => <option key={p} value={p}>{t(`tips.per.${p}`)}</option>)}
        </select>
      </label>
      {groups.length === 0 && <p className="tt-muted tt-text-13 tt-m-0">{t("tips.none")}</p>}
      <div className="tt-shift-list">
        {(all ? groups : groups.slice(0, FIRST)).map(s => (
          <div key={s.id} className="tt-shift">
            <div className="tt-cashbox-head">
              <span>
                <strong>{money(s.pool.poolCents, s.pool.currency)}</strong>
                <span className="tt-muted">{SEP}{dates(s)}{s.shiftIds.length > 1 && `${SEP}${t("tips.shifts", { n: s.shiftIds.length })}`}</span>
              </span>
              <div className="tt-cashbox-actions">
                {s.split && (
                  <button className="tt-btn tt-btn-ghost tt-btn-sm" aria-expanded={shown === s.id} onClick={() => setShown(shown === s.id ? null : s.id)}>
                    {t("tips.see")}
                  </button>
                )}
                {(!s.split || splitIsStale(s)) && s.pool.poolCents > 0 && (
                  <button className="tt-btn tt-btn-primary tt-btn-sm" onClick={() => setOpen(s.id)}>{t(s.split ? "tips.again" : "tips.split")}</button>
                )}
              </div>
            </div>
            {!s.split ? (
              <p className="tt-shift-why"><span className="tt-shift-flag">{t("tips.waiting")}</span>{s.current && <span className="tt-muted"> {t("tips.current")}</span>}</p>
            ) : (
              <p className="tt-shift-why tt-muted">{t("tips.doneBy", { who: s.split.createdBy, n: s.split.shares.length })}</p>
            )}
            {splitIsStale(s) && (
              <p className="tt-shift-why"><span className="tt-shift-flag">{t("tips.stale", { was: money(s.split!.poolCents, s.pool.currency), now: money(s.pool.poolCents, s.pool.currency) })}</span></p>
            )}
            {s.shiftIds.length === 1 && s.pool.beforeCents > 0 && (
              <p className="tt-shift-why tt-muted">{t("tips.before", { amount: money(s.pool.beforeCents, s.pool.currency) })}</p>
            )}
            {s.split && shown === s.id && (
              <>
                <div className="tt-cashbox-sum" role="table" aria-label={t("tips.sheetTitle")}>
                  {s.split.shares.map((p, i) => (
                    <div key={i} className="tt-cashbox-line" role="row">
                      <span role="cell">{p.name}{s.split!.basis !== "equal" && <span className="tt-muted">{SEP}{s.split!.basis === "hours" ? formatDuration(p.units * 0.6, locale) : t("tips.points", { n: p.units / 100 })}</span>}</span>
                      <span role="cell">{money(p.amountCents, s.pool.currency)}</span>
                    </div>
                  ))}
                </div>
                <div className="tt-cashbox-actions">
                  <button className="tt-btn tt-btn-ghost tt-btn-sm" onClick={() => print(s)}>{t("tips.print")}</button>
                  {!splitIsStale(s) && <button className="tt-btn tt-btn-ghost tt-btn-sm" onClick={() => setOpen(s.id)}>{t("tips.fix")}</button>}
                </div>
              </>
            )}
          </div>
        ))}
      </div>
      {!all && groups.length > FIRST && (
        <button className="tt-btn tt-btn-ghost tt-btn-sm tt-mt-4" onClick={() => setAll(true)}>{t("tips.all", { n: groups.length })}</button>
      )}
      {editing && (
        <TipSplitDialog
          key={`${editing.id}:${editing.split?.id ?? ""}:${editing.pool.poolCents}`}
          group={editing}
          people={people}
          last={groups.find(g => g.split && g.period === editing.period)?.split ?? null}
          dates={dates(editing)}
          onClose={() => setOpen(null)}
          onChanged={() => { setOpen(null); router.refresh(); }}
          onSaved={() => { setOpen(null); setShown(editing.id); router.refresh(); }}
        />
      )}
    </div>
  );
}
