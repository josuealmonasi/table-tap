"use client";

import { useId, type JSX } from "react";
import { useT } from "@/lib/i18n/context";

interface Props {
  choices: number[];
  people: number;
  busy: boolean;
  onChange: (people: number) => void;
}

export default function SplitPeopleField({ choices, people, busy, onChange }: Props): JSX.Element {
  const t = useT();
  const id = useId();
  if (choices.length === 0) return <p className="tt-muted" role="status">{t("slots.balanceTooSmall")}</p>;
  if (choices.length === 1) return <p className="tt-muted">{t("slots.fixedParts", { n: choices[0] })}</p>;

  return <div className="tt-field">
    <label className="tt-mod-label" htmlFor={id}>{t("split.people")}</label>
    <select id={id} className="tt-input" value={people} disabled={busy} onChange={e => onChange(Number(e.target.value))}>
      {choices.map(n => <option key={n} value={n}>{n}</option>)}
    </select>
  </div>;
}
