"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useT } from "@/lib/i18n/context";
import { CheckIcon } from "@/components/ui/icons.react-component";
import { setupLeft, type SetupStep } from "@/lib/setup-steps";

const HIDDEN = "tt-setup-hidden";

interface SetupChecklistProps {
  steps: SetupStep[];
}

/**
 * What a new restaurant still has to do to take orders and money, at the top
 * of the owner's home until it is done. Each line is worked out from what the
 * restaurant has, and opens the screen that does it. The owner may put it
 * away; that is remembered in this browser only.
 */
export default function SetupChecklist({ steps }: SetupChecklistProps) {
  const t = useT();
  const [hidden, setHidden] = useState(true);

  // Read after mounting: the server does not know what this browser put away.
  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(HIDDEN) === "1");
    } catch {
      setHidden(false);
    }
  }, []);

  if (hidden || !setupLeft(steps)) return null;

  function hide(): void {
    setHidden(true);
    try {
      window.localStorage.setItem(HIDDEN, "1");
    } catch {
      // Private mode: it goes away for this visit only.
    }
  }

  return (
    <div className="tt-section tt-setup">
      <div className="tt-section-head tt-setup-head">
        <h3 className="tt-serif tt-m-0">{t("setup.title")}</h3>
        <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={hide}>{t("setup.hide")}</button>
      </div>
      <p className="tt-muted tt-text-13 tt-mt-0">{t("setup.hint")}</p>
      <ol className="tt-setup-list">
        {steps.map(step => (
          <li key={step.key} className={`tt-setup-step${step.done ? " tt-setup-done" : ""}`}>
            <span className="tt-setup-mark" aria-hidden="true">{step.done && <CheckIcon size={14} weight="bold" />}</span>
            <span className="tt-setup-text">
              {/* One line of its own: the text column stacks its children, and
                  "· opcional" on its own was a row that began with the dot.
                  No-break spaces keep "title · opcional" in one piece. */}
              <span>
                <strong>{t(`setup.${step.key}`)}</strong>
                {step.optional && <span className="tt-muted">{"\u00a0·\u00a0"}{t("setup.optional")}</span>}
              </span>
              <span className="tt-muted tt-setup-hint">{t(`setup.${step.key}Hint`)}</span>
            </span>
            {step.done ? (
              <span className="tt-muted tt-setup-state">{t("setup.done")}</span>
            ) : (
              <Link className="tt-btn tt-btn-outline tt-btn-sm tt-setup-go" href={step.href}>{t("setup.go")}</Link>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
