"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import SaldoLoadDialog, { type SaldoTerms } from "@/components/dashboard/SaldoLoadDialog.react-component";
import { useT } from "@/lib/i18n/context";

/** Opens a till top-up. The page shows it only where the route would accept one. */
export default function SaldoLoadCard({ terms }: { terms: SaldoTerms }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  function close(credited: boolean): void {
    setOpen(false);
    if (credited) router.refresh();
  }

  return (
    <div className="tt-section">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("saldoLoad.title")}</h3>
        <span className="tt-muted tt-text-12">{t("saldoLoad.intro")}</span>
      </div>
      <button type="button" className="tt-btn tt-btn-primary" onClick={() => setOpen(true)}>{t("saldoLoad.open")}</button>
      {open && <SaldoLoadDialog terms={terms} onClose={close} />}
    </div>
  );
}
