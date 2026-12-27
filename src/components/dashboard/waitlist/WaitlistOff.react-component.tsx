"use client";

import Link from "next/link";
import { WaitlistIcon } from "@/components/ui/icons.react-component";
import { useT } from "@/lib/i18n/context";

/** The list is switched off: what it does, and where whoever may turns it on. */
export default function WaitlistOff({ canSwitchOn }: { canSwitchOn: boolean }) {
  const t = useT();
  return (
    <div className="tt-section">
      <div className="tt-empty">
        <WaitlistIcon size={40} className="tt-empty-icon" />
        <strong>{t("waitlist.offTitle")}</strong>
        <p className="tt-muted tt-text-13 tt-m-0 tt-mt-1 tt-mb-4">{t(canSwitchOn ? "waitlist.offHint" : "waitlist.offAsk")}</p>
        {canSwitchOn && <Link className="tt-btn tt-btn-primary tt-btn-sm" href="/dashboard/settings#waitlist">{t("waitlist.goSettings")}</Link>}
      </div>
    </div>
  );
}
