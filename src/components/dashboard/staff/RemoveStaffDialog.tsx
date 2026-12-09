"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n/context";
import { formatCode } from "@/lib/accounts";
import type { RemovalResult } from "@/hooks/useStaff";

interface RemovalImpact {
  printer: boolean;
  accountsOpened: number;
  role: string;
}

function isRemovalImpact(value: unknown): value is RemovalImpact {
  return value !== null && typeof value === "object"
    && "printer" in value && typeof value.printer === "boolean"
    && "accountsOpened" in value && typeof value.accountsOpened === "number"
    && Number.isSafeInteger(value.accountsOpened) && value.accountsOpened >= 0
    && "role" in value && typeof value.role === "string" && value.role.length > 0;
}

interface RemoveStaffDialogProps {
  /** The member being removed, or null when closed. */
  member: { id: string; name: string } | null;
  busy: boolean;
  onRemove: (id: string, options: { resetPrinter: boolean; resetAccounts: boolean }) => Promise<RemovalResult | null>;
  onClose: () => void;
}

/**
 * Removing a login does not take back the links its person may have copied:
 * the kitchen printer's link and the customer-account links they opened. The
 * owner chooses here whether to reset them (security sweep 2026-11-24), and
 * gets the new printer link and account codes once, to hand on.
 */
export default function RemoveStaffDialog({ member, busy, onRemove, onClose }: RemoveStaffDialogProps) {
  const t = useT();
  const [preview, setPreview] = useState<{ memberId: string; impact: RemovalImpact | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [resetPrinter, setResetPrinter] = useState(false);
  const [resetAccounts, setResetAccounts] = useState(false);
  const [result, setResult] = useState<RemovalResult | null>(null);
  const memberId = member?.id;
  const currentPreview = preview?.memberId === memberId ? preview : null;
  const impact = currentPreview?.impact;

  useEffect(() => {
    if (!memberId) return;
    let live = true;
    setPreview(null);
    setResult(null);
    setResetAccounts(false);
    fetch(`/api/staff?removal=${encodeURIComponent(memberId)}`)
      .then(async r => r.ok ? await r.json() as unknown : null)
      .catch(() => null)
      .then(found => {
        if (!live) return;
        if (!isRemovalImpact(found)) {
          setPreview({ memberId, impact: null });
          return;
        }
        setPreview({ memberId, impact: found });
        // Managers and owners could open the printer settings: reset by default.
        setResetPrinter(found.printer && (found.role === "manager" || found.role === "owner"));
      });
    return () => {
      live = false;
    };
  }, [memberId, attempt]);

  function retryPreview(): void {
    setPreview(null);
    setAttempt(count => count + 1);
  }

  async function remove(): Promise<void> {
    if (!member || !impact || busy) return;
    const done = await onRemove(member.id, {
      resetPrinter: impact.printer && resetPrinter,
      resetAccounts: Boolean(impact.accountsOpened && resetAccounts),
    });
    if (!done) return;
    if (done.printerReset === undefined && done.accountsReset === undefined) onClose();
    else setResult(done);
  }

  const printerUrl = result?.printerToken && typeof window !== "undefined"
    ? `${window.location.origin}/api/print/cloudprnt/${result.printerToken}` : null;

  return (
    <Modal open={member !== null} onClose={() => { if (!busy) onClose(); }} maxWidth={480}
      title={result ? t("dash.removeDoneTitle") : t("dash.removeConfirm", { name: member?.name ?? "" })}>
      {result ? (
        <>
          {result.printerReset === true && printerUrl && <>
            <p>{t("dash.removeNewPrinterLink")}</p>
            <input className="tt-input" readOnly value={printerUrl} onFocus={e => e.currentTarget.select()} />
          </>}
          {result.printerReset === false && <p className="tt-field-error" role="alert">{t("dash.removePrinterResetFailed")}</p>}
          {result.accountsReset === true && (result.accounts ?? []).length > 0 && <>
            <p>{t("dash.removeNewAccountCodes")}</p>
            <ul style={{ listStyle: "none", padding: 0, margin: "var(--tt-space-2) 0 0" }}>
              {(result.accounts ?? []).map(a => <li key={a.id}><strong>{a.name}</strong> · {formatCode(a.code)}</li>)}
            </ul>
          </>}
          {result.accountsReset === false && <p className="tt-field-error" role="alert">{t("dash.removeAccountsResetFailed")}</p>}
          <div className="tt-dialog-actions">
            <button type="button" className="tt-btn tt-btn-primary" onClick={onClose}>{t("common.done")}</button>
          </div>
        </>
      ) : (
        <>
          <p className="tt-muted">{t("dash.removeConfirmMsg")}</p>
          {!currentPreview && <p className="tt-muted" role="status">{t("dash.removeChecking")}</p>}
          {currentPreview && !impact && (
            <>
              <p className="tt-field-error" role="alert">{t("dash.removePreviewFailed")}</p>
              <button type="button" className="tt-btn tt-btn-ghost" onClick={retryPreview}>{t("dash.removeRetry")}</button>
            </>
          )}
          {impact?.printer && (
            <label className="tt-check" style={{ alignItems: "flex-start", marginTop: "var(--tt-space-3)" }}>
              <input type="checkbox" checked={resetPrinter} onChange={e => setResetPrinter(e.target.checked)} />
              <span>{t("dash.removeResetPrinter")}<br /><small className="tt-muted">{t("dash.removeResetPrinterHelp")}</small></span>
            </label>
          )}
          {impact && impact.accountsOpened > 0 && (
            <label className="tt-check" style={{ alignItems: "flex-start", marginTop: "var(--tt-space-3)" }}>
              <input type="checkbox" checked={resetAccounts} onChange={e => setResetAccounts(e.target.checked)} />
              <span>{t("dash.removeResetAccounts", { n: impact.accountsOpened })}<br /><small className="tt-muted">{t("dash.removeResetAccountsHelp")}</small></span>
            </label>
          )}
          <div className="tt-dialog-actions">
            <button type="button" className="tt-btn tt-btn-ghost" onClick={onClose} disabled={busy}>{t("common.cancel")}</button>
            <button type="button" className="tt-btn tt-btn-danger" onClick={() => void remove()} disabled={busy || !impact}>
              {t("common.remove")}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
