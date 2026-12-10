"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast";

interface WalletSwitchProps {
  enabled: boolean;
}

/**
 * "Tarjeta en Wallet": whether diners may add their card to Apple Wallet or
 * Google Wallet. Shown only once the deployment has a wallet's credentials;
 * saved the moment it is flipped, and put back if the save fails.
 */
export default function WalletSwitch({ enabled }: WalletSwitchProps) {
  const t = useT();
  const toast = useToast();
  const [on, setOn] = useState(enabled);
  const [saving, setSaving] = useState(false);

  async function flip(next: boolean): Promise<void> {
    setOn(next);
    setSaving(true);
    try {
      const res = await fetch("/api/loyalty/wallet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOn(!next);
        toast(data.error ?? t("apiErr.generic"), "error");
        return;
      }
      toast(t("loyaltyAdmin.saved"));
    } catch {
      setOn(!next);
      toast(t("done.networkError"), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="tt-section">
      <label className="tt-settings-toggle">
        <span>{t("wallet.switchLabel")}</span>
        <span className="tt-switch">
          <input
            type="checkbox"
            aria-label={t("wallet.switchLabel")}
            checked={on}
            disabled={saving}
            onChange={e => void flip(e.target.checked)}
          />
          <span className="tt-switch-track" />
        </span>
      </label>
      <p className="tt-muted" style={{ fontSize: 12, margin: 0 }}>{t("wallet.switchHint")}</p>
    </section>
  );
}
