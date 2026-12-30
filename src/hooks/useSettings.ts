"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import type { FiscalSettings } from "@/lib/fiscal-settings";
import type { Restaurant } from "@/lib/types";
import type { TipPeriod } from "@/lib/tip-split";
import type { MenuSchedule } from "@/lib/menu-schedule";
import type { WaitlistQrMode } from "@/lib/waitlist";

/** The restaurant fields editable from Settings (server enforces per role). */
export type SettingsInput = Pick<
  Restaurant,
  | "name"
  | "logo"
  | "tagline"
  | "currency"
  | "timezone"
  | "service_pct"
  | "service_enabled"
  | "tax_pct"
  | "support_limit"
  | "tax_show_breakdown"
  | "accepting_orders"
  | "cover_url"
  | "cover_enabled"
  | "logo_url"
  | "allow_pay_later"
  | "badges_enabled"
  | "deals_tab_enabled"
  | "split_enabled"
  | "factura_requests_enabled"
  | "factura_contact"
  | "low_stock_alerts_enabled"
  | "low_stock_threshold"
  | "ticket_warn_minutes"
  | "ticket_late_minutes"
  | "auto_print_kitchen"
  | "ticket_font"
  | "print_ticket_at_till"
> & FiscalSettings & {
  /** Order ahead, saved in `restaurant_pickup_settings` (`pickup-settings.ts`). */
  /** How often tips are shared; read on its own, never with the membership. */
  tip_period: TipPeriod;
  pickup_enabled: boolean;
  pickup_prep_minutes: number;
  pickup_hours: MenuSchedule | null;
  /** The waitlist, saved in `restaurant_waitlist_settings`. `renew` makes a new printed QR. */
  waitlist_enabled: boolean;
  waitlist_qr_mode: WaitlistQrMode;
  waitlist_phone_seconds: number;
  waitlist_renew: true;
};

/**
 * Saves restaurant settings through the role-checked /api/settings route
 * (owners edit everything; managers only the operational fields). On success
 * it router.refresh()es so the server re-renders. Toasts on success/failure.
 */
export function useSettings() {
  const router = useRouter();
  const toast = useToast();
  const t = useT();
  const [saving, setSaving] = useState(false);

  /** @param messageKey i18n key for the success toast. */
  async function save(
    input: Partial<SettingsInput>,
    messageKey = "dash.settingsSaved",
  ): Promise<boolean> {
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) {
        // The route already answers in the caller's language.
        toast(data.error ?? t("dash.settingsSaveFailed"), "error");
        return false;
      }
      toast(t(data.trialEnded ? "trial.rfcUsed" : messageKey));
      router.refresh();
      return true;
    } catch {
      toast(t("dash.networkError"), "error");
      return false;
    } finally {
      setSaving(false);
    }
  }

  return { saving, save };
}
