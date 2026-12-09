"use client";

import { useT } from "@/lib/i18n/context";
import { SEP } from "@/lib/separator";

/** One order a code could mean: its full code, and where it was served. */
export interface CodeChoice {
  key: string;
  code: string;
  where: string | null;
}

/**
 * A code search that matched more than one order, said out loud.
 *
 * Tickets printed before 2026-12-02 carry four characters, and two orders can
 * share four. A screen that opens one order from a code must never pick one of
 * them quietly: this lists every match with its full code, and whoever holds
 * the ticket picks.
 */
export default function AmbiguousCodeNotice({
  choices,
  onPick,
}: {
  choices: CodeChoice[];
  onPick: (key: string) => void;
}) {
  const t = useT();
  if (choices.length < 2) return null;
  return (
    <div role="status" className="tt-section" style={{ marginTop: "var(--tt-space-3)" }}>
      <p className="tt-muted" style={{ fontSize: 13, marginTop: 0 }}>
        {t("orders.codeAmbiguous", { n: choices.length })}
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--tt-space-2)" }}>
        {choices.map(choice => (
          <button
            key={choice.key}
            type="button"
            className="tt-btn tt-btn-ghost tt-btn-sm"
            onClick={() => onPick(choice.key)}
          >
            <strong>{choice.code}</strong>
            {choice.where && `${SEP}${choice.where}`}
          </button>
        ))}
      </div>
    </div>
  );
}
