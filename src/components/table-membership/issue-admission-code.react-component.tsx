"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/context";

interface IssueAdmissionCodeProps {
  restaurantId: string;
  tableId: string;
}

export default function IssueAdmissionCode({ restaurantId, tableId }: IssueAdmissionCodeProps) {
  const t = useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function issue(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setCode("");
    setError("");
    try {
      const response = await fetch("/api/table-membership", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restaurantId, tableId }),
      });
      const data = await response.json();
      if (!response.ok || typeof data.code !== "string") setError(data.error ?? t("join.issueFailed"));
      else setCode(data.code);
    } catch {
      setError(t("join.issueFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={busy} onClick={issue}>{t("join.issueCode")}</button>
      {code && <p role="status">{t("join.shareCode", { code })}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
