"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateLocale, formatMoney } from "@/lib/format";
import { formatDuration } from "@/lib/elapsed";
import { escapeHtml } from "@/lib/html";
import { SEP } from "@/lib/separator";
import { splitIsStale, TIP_SPLIT_DAYS, type TipPerson, type TipShift } from "@/lib/tip-split";
import TipSplitDialog from "./TipSplitDialog.react-component";

interface TipSplitCardProps {
  shifts: TipShift[];
  people: TipPerson[];
  timeZone: string;
  restaurantName: string;
}

/** Shown before "see them all": about what a week of one shift a day fills. */
const FIRST = 5;

/** The last two weeks' shifts with tips: which are shared, among whom, and which still wait. */
export default function TipSplitCard({ shifts, people, timeZone, restaurantName }: TipSplitCardProps) {
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const editing = shifts.find(s => s.id === open) ?? null;
  const money = (cents: number, currency: string) => formatMoney(cents / 100, currency);
  const day = (iso: string) => new Date(iso).toLocaleString(dateLocale(locale), { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const time = (iso: string) => new Date(iso).toLocaleTimeString(dateLocale(locale), { timeZone, hour: "2-digit", minute: "2-digit" });

  /** The sheet each person signs for their part. */
  function print(shift: TipShift): void {
    const w = window.open("", "_blank", "width=720,height=900");
    if (!w || !shift.split) return;
    const rows = shift.split.shares.map(s =>
      `<tr><td style="padding:10px 24px 10px 0">${escapeHtml(s.name)}</td><td style="text-align:right;padding-right:32px">${escapeHtml(money(s.amountCents, shift.pool.currency))}</td>` +
      `<td style="border-bottom:1px solid #111113;width:220px"></td></tr>`).join("");
    w.document.write(
      `<!doctype html><title>${escapeHtml(t("tips.sheetTitle"))}</title><body style="font-family:system-ui,sans-serif;padding:28px;color:#111113">` +
      `<h1 style="margin:0;font-size:20px">${escapeHtml(t("tips.sheetTitle"))}</h1>` +
      `<p style="margin:4px 0 18px;color:#70707a">${escapeHtml(restaurantName)}${SEP}${escapeHtml(day(shift.openedAt))}–${escapeHtml(time(shift.closedAt))}</p>` +
      `<table style="font-size:14px;border-collapse:collapse"><tr><th></th><th></th><th style="font-weight:400;color:#70707a;text-align:left">${escapeHtml(t("tips.signed"))}</th></tr>${rows}` +
      `<tr style="font-weight:700"><td style="padding-top:14px">${escapeHtml(t("tips.total"))}</td><td style="text-align:right;padding:14px 32px 0 0">${escapeHtml(money(shift.split.poolCents, shift.pool.currency))}</td><td></td></tr></table></body>`,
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
      <p className="tt-muted tt-text-13 tt-mt-0">{t("tips.hint", { days: TIP_SPLIT_DAYS })}</p>
      <div className="tt-shift-list">
        {(all ? shifts : shifts.slice(0, FIRST)).map(s => (
          <div key={s.id} className="tt-shift">
            <div className="tt-cashbox-head">
              <span>
                <strong>{money(s.pool.poolCents, s.pool.currency)}</strong>
                <span className="tt-muted">{SEP}{day(s.openedAt)}–{time(s.closedAt)}</span>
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
              <p className="tt-shift-why"><span className="tt-shift-flag">{t("tips.waiting")}</span></p>
            ) : (
              <p className="tt-shift-why tt-muted">{t("tips.doneBy", { who: s.split.createdBy, n: s.split.shares.length })}</p>
            )}
            {splitIsStale(s) && (
              <p className="tt-shift-why"><span className="tt-shift-flag">{t("tips.stale", { was: money(s.split!.poolCents, s.pool.currency), now: money(s.pool.poolCents, s.pool.currency) })}</span></p>
            )}
            {s.pool.beforeCents > 0 && (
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
      {!all && shifts.length > FIRST && (
        <button className="tt-btn tt-btn-ghost tt-btn-sm tt-mt-4" onClick={() => setAll(true)}>{t("tips.all", { n: shifts.length })}</button>
      )}
      {editing && (
        <TipSplitDialog
          key={`${editing.id}:${editing.split?.id ?? ""}:${editing.pool.poolCents}`}
          shift={editing}
          people={people}
          last={shifts.find(s => s.split)?.split ?? null}
          onClose={() => setOpen(null)}
          onChanged={() => { setOpen(null); router.refresh(); }}
          onSaved={() => { setOpen(null); setShown(editing.id); router.refresh(); }}
        />
      )}
    </div>
  );
}
