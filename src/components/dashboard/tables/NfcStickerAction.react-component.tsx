"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";

interface NfcStickerActionProps {
  tableTitle: string;
  url: string;
}

export default function NfcStickerAction({ tableTitle, url }: NfcStickerActionProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const t = useT();
  const toast = useToast();

  function openGuide(): void {
    setOpen(true);
  }

  function closeGuide(): void {
    setOpen(false);
  }

  async function copyUrl(): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      toast(t("dash.nfcCopied"));
    } catch {
      toast(t("dash.nfcCopyFailed"), "error");
    }
  }

  return (
    <>
      <button className="tt-btn tt-btn-outline tt-btn-sm" type="button" onClick={openGuide}>
        {t("dash.nfcAction")}
      </button>
      <Modal open={open} onClose={closeGuide} title={t("dash.nfcTitle", { table: tableTitle })} maxWidth={460}>
        <p className="tt-qr-url">{url}</p>
        <ol className="tt-steps">
          <li>{t("dash.nfcBuy")}</li>
          <li>{t("dash.nfcWrite")}</li>
          <li>{t("dash.nfcLock")}</li>
          <li>{t("dash.nfcPlace")}</li>
        </ol>
        <div className="tt-dialog-actions">
          <button className="tt-btn tt-btn-primary tt-btn-sm" type="button" onClick={copyUrl}>
            {t("dash.nfcCopy")}
          </button>
          <button className="tt-btn tt-btn-ghost tt-btn-sm" type="button" onClick={closeGuide}>
            {t("menu.close")}
          </button>
        </div>
      </Modal>
    </>
  );
}
