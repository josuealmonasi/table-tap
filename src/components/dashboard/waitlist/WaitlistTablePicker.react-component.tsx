"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/context";
import { SEP } from "@/lib/separator";
import type { WaitlistEntry, WaitlistTable } from "@/lib/waitlist";

interface WaitlistTablePickerProps {
  entry: WaitlistEntry;
  /** Free tables, in the order they are read off the floor. */
  tables: WaitlistTable[];
  busy: boolean;
  onPlace: (table: WaitlistTable, seat: boolean) => void;
}

/** Any free table for a group: call it over, or sit it down when it is already there. */
export default function WaitlistTablePicker({ entry, tables, busy, onPlace }: WaitlistTablePickerProps) {
  const t = useT();
  const fits = (table: WaitlistTable): boolean => table.seats === null || table.seats >= entry.party;
  const ordered = [...tables.filter(fits), ...tables.filter(table => !fits(table))];
  const [picked, setPicked] = useState(entry.table_id ?? "");
  const table = ordered.find(option => option.id === picked);
  if (ordered.length === 0) return <p className="tt-muted tt-m-0">{t("waitlist.noTables")}</p>;
  return (
    <div className="tt-wait-pick">
      <fieldset className="tt-tips-people">
        <legend className="tt-mod-label">{t("waitlist.freeTables")}</legend>
        <div className="tt-wait-tables">
          {ordered.map(option => (
            <label key={option.id} className="tt-wait-table">
              <input type="radio" name="waitlist-table" checked={picked === option.id} onChange={() => setPicked(option.id)} />
              <span>
                {t("dash.tableN", { label: option.label })}
                {option.seats !== null && <span className="tt-muted">{SEP}{t(fits(option) ? "waitlist.seats" : "waitlist.seatsFew", { n: option.seats })}</span>}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="tt-muted tt-text-12 tt-m-0">{t("waitlist.callHint")}</p>
      <div className="tt-prodform-actions tt-mt-4">
        <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={!table || busy} onClick={() => table && onPlace(table, false)}>{t("waitlist.call")}</button>
        <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={!table || busy} onClick={() => table && onPlace(table, true)}>{t("waitlist.seatNow")}</button>
      </div>
    </div>
  );
}
