"use client";

import { useT } from "@/lib/i18n/context";
import PlanLock from "@/components/dashboard/plan/PlanLock.react-component";

interface OwnTerminalCardProps {
  /** The plan has the register, where a sale on the terminal is recorded. */
  registerAllowed: boolean;
  /** The plan lets a table order first and pay at the end. */
  tablesAllowed: boolean;
  /** The cheapest plan with the register, when this one lacks it. */
  unlocksWith: string;
}

/**
 * The restaurant's own card terminal, beside the Stripe card.
 *
 * An owner who already has a terminal read the Stripe card alone as "you must
 * change how you charge". This says they can keep it, that we take nothing
 * from those sales, and what to do so the app records them.
 */
export default function OwnTerminalCard({ registerAllowed, tablesAllowed, unlocksWith }: OwnTerminalCardProps) {
  const t = useT();
  const steps = tablesAllowed ? ["tables", "charge", "deposits"] : ["till", "deposits"];
  return (
    <div className="tt-section" id="terminal">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("ownTerminal.title")}</h3>
        <span className="tt-muted tt-text-12">{t("ownTerminal.hint")}</span>
      </div>
      <p className="tt-text-14 tt-mt-0">{t("ownTerminal.body")}</p>
      {registerAllowed ? (
        <>
          <ol className="tt-terminal-steps">
            {steps.map(step => <li key={step}>{t(`ownTerminal.step.${step}`)}</li>)}
          </ol>
          {tablesAllowed && <p className="tt-muted tt-text-13 tt-mb-0">{t("ownTerminal.both")}</p>}
        </>
      ) : (
        <PlanLock feature="pos" unlocksWith={unlocksWith} isOwner compact />
      )}
    </div>
  );
}
