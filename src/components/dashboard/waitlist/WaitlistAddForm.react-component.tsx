"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/context";
import { WAITLIST_NAME_MAX, WAITLIST_PARTY_MAX } from "@/lib/waitlist";

interface WaitlistAddFormProps {
  busy: boolean;
  /** Whether the group was written down. */
  onAdd: (name: string, party: number) => Promise<boolean>;
}

/** A group without a phone to scan with. */
export default function WaitlistAddForm({ busy, onAdd }: WaitlistAddFormProps) {
  const t = useT();
  const [name, setName] = useState("");
  const [party, setParty] = useState("");
  const people = Number(party);
  const ready = name.trim() !== "" && Number.isInteger(people) && people >= 1 && people <= WAITLIST_PARTY_MAX;
  return (
    <form className="tt-prodform" onSubmit={e => { e.preventDefault(); if (ready) void onAdd(name, people); }}>
      <p className="tt-muted tt-text-13 tt-m-0">{t("waitlist.addHint")}</p>
      <label className="tt-field">
        <span className="tt-mod-label">{t("waitlist.name")}</span>
        <input className="tt-input" value={name} maxLength={WAITLIST_NAME_MAX} autoFocus onChange={e => setName(e.target.value)} />
      </label>
      <label className="tt-field">
        <span className="tt-mod-label">{t("waitlist.party")}</span>
        <input className="tt-input" type="number" inputMode="numeric" min={1} max={WAITLIST_PARTY_MAX} value={party} onChange={e => setParty(e.target.value)} />
      </label>
      <div className="tt-prodform-actions">
        <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm" disabled={!ready || busy}>{t("waitlist.add")}</button>
      </div>
    </form>
  );
}
