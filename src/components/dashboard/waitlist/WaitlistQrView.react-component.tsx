"use client";

import { useT } from "@/lib/i18n/context";
import type { WaitlistQr } from "@/lib/waitlist";

/** The QR, as large as the screen lets it be: it is scanned off a waiter's phone. */
export default function WaitlistQrView({ qr }: { qr: WaitlistQr }) {
  const t = useT();
  return (
    <div className="tt-wait-qr">
      <div className="tt-wait-qr-code" role="img" aria-label={t("waitlist.qrAlt")} dangerouslySetInnerHTML={{ __html: qr.svg }} />
      <p className="tt-m-0">{t("waitlist.qrHelp")}</p>
      <p className="tt-m-0 tt-muted tt-text-12">{t(qr.mode === "rotating" ? "waitlist.qrRotating" : "waitlist.qrPrinted")}</p>
    </div>
  );
}
