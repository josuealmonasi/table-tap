"use client";

import type { JSX } from "react";
import { useState } from "react";
import { useT } from "@/lib/i18n/context";
import { MIN_SHARES, shareChoices } from "@/lib/split-shares";
import SplitPeopleField from "./SplitPeopleField.react-component";

interface Props { outstanding: number; busy: boolean; onStart: (people: number) => Promise<void> }
export default function SplitStart({ outstanding, busy, onStart }: Props): JSX.Element {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [requestedPeople, setRequestedPeople] = useState(MIN_SHARES);
  const choices = shareChoices(Math.round(outstanding * 100));
  const people = Math.min(requestedPeople, choices[choices.length - 1] ?? MIN_SHARES);
  const peopleField = <SplitPeopleField choices={choices} people={people} busy={busy} onChange={setRequestedPeople} />;

  if (choices.length === 0) return <div className="tt-split">{peopleField}</div>;

  return <div className="tt-split">
    <label className="tt-split-ask">
      <input type="checkbox" checked={asking} disabled={busy} onChange={e => setAsking(e.target.checked)} />
      <span>{t("split.ask")}</span>
    </label>
    {asking && <>
      <p className="tt-muted">{t("slots.startHint")}</p>
      {peopleField}
      <button type="button" className="tt-btn tt-btn-primary tt-split-start" disabled={busy} onClick={() => onStart(people)}>
        {t("slots.start", { n: people })}
      </button>
    </>}
  </div>;
}
