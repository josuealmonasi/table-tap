"use client";

import { useLocale, useT } from "@/lib/i18n/context";
import { formatAgo } from "@/lib/elapsed";
import { SEP } from "@/lib/separator";
import type { WaitlistEntry, WaitlistTable } from "@/lib/waitlist";

interface WaitlistRowProps {
  entry: WaitlistEntry;
  /** Null until mounted: a relative time rendered on the server is already wrong. */
  now: number | null;
  /** The table this group is called to. */
  held: WaitlistTable | undefined;
  /** The table the app offers it. */
  suggested: WaitlistTable | undefined;
  busy: boolean;
  onPlace: (table: WaitlistTable, seat: boolean) => void;
  onPick: () => void;
  onNoShow: () => void;
  onRemove: () => void;
}

/** One group: who, how many, how long, and the next thing to do with it. */
export default function WaitlistRow({ entry, now, held, suggested, busy, onPlace, onPick, onNoShow, onRemove }: WaitlistRowProps) {
  const t = useT();
  const { locale } = useLocale();
  const ago = (at: string | null): string => at && now !== null ? formatAgo(at, now, locale) : "";
  const called = entry.status === "called";
  return (
    <li className={`tt-wait-row${called ? " tt-wait-row-called" : ""}`}>
      <div className="tt-wait-row-who">
        <strong>{entry.name}</strong>
        <span className="tt-muted tt-text-13">
          {[t(entry.party === 1 ? "waitlist.peopleOne" : "waitlist.people", { n: entry.party }), ago(entry.created_at)].filter(Boolean).join(SEP)}
        </span>
        {called && <span className="tt-text-13">{t("waitlist.calledTo", { table: held?.label ?? "" })} {ago(entry.called_at)}</span>}
        {!entry.phone && <span className="tt-muted tt-text-12">{t("waitlist.noPhone")}</span>}
      </div>
      <div className="tt-wait-row-actions">
        {called && held && <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy} onClick={() => onPlace(held, true)}>{t("waitlist.seat")}</button>}
        {called && <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={busy} onClick={onNoShow}>{t("waitlist.noShow")}</button>}
        {!called && suggested && <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy} onClick={() => onPlace(suggested, false)}>{t("waitlist.callTo", { table: suggested.label })}</button>}
        <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={busy} onClick={onPick}>{t(called || suggested ? "waitlist.otherTable" : "waitlist.pickTable")}</button>
      </div>
      {!called && <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm tt-wait-row-remove" disabled={busy} onClick={onRemove}>{t("waitlist.remove")}</button>}
    </li>
  );
}
