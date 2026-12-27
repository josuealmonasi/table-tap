"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/context";
import type { SettingsInput } from "@/hooks/useSettings";
import { summarizeSchedule, type MenuSchedule } from "@/lib/menu-schedule";
import type { PickupRefusal } from "@/lib/checkout/pickup";
import { PICKUP_PREP_MAX, PICKUP_PREP_MIN } from "@/lib/pickup-limits";
import SettingsToggle from "./SettingsToggle.react-component";
import PickupShare from "./PickupShare.react-component";
import PlanLock from "@/components/dashboard/plan/PlanLock.react-component";
import ScheduleDialog from "@/components/dashboard/menu/ScheduleDialog.react-component";

/** The saved pickup settings, as Settings reads them. No row reads as off, 20 minutes, no hours. */
export interface PickupSettingsView {
  enabled: boolean;
  prepMinutes: number;
  hours: MenuSchedule | null;
}

interface PickupCardProps {
  settings: PickupSettingsView;
  isOwner: boolean;
  /** Whether the plan includes order ahead (Servicio, Casa, Grupo). */
  allowed: boolean;
  /** The cheapest plan with it, when this one lacks it. */
  unlocksWith: string;
  /** The restaurant's general link: the only place pickup is offered. */
  link: string;
  /** Why no pickup can be taken right now, as checkout answers it; null when it can. */
  intake: PickupRefusal | null;
  saving: boolean;
  save: (input: Partial<SettingsInput>) => Promise<boolean>;
}

/**
 * Order ahead ("Recoger en el local"). The owner sets everything; a manager
 * may switch it on or off for the night and change the preparation time, not
 * the hours — the same split `POST /api/settings` enforces. Off the tier the
 * card names the plan that has it, and still lets a switch left on be turned
 * off. The server answers every refusal (no hours, no card payments) in the
 * owner's language, and the switch goes back.
 */
export default function PickupCard({ settings, isOwner, allowed, unlocksWith, link, intake, saving, save }: PickupCardProps) {
  const t = useT();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [prepText, setPrepText] = useState(String(settings.prepMinutes));
  const [hoursOpen, setHoursOpen] = useState(false);

  async function toggle(next: boolean): Promise<void> {
    setEnabled(next);
    if (!(await save({ pickup_enabled: next }))) setEnabled(!next);
  }

  async function commitPrep(): Promise<void> {
    const n = Math.round(Number(prepText));
    const next = Number.isFinite(n) && prepText.trim() !== "" ? Math.min(PICKUP_PREP_MAX, Math.max(PICKUP_PREP_MIN, n)) : settings.prepMinutes;
    setPrepText(String(next));
    if (next === settings.prepMinutes) return;
    if (!(await save({ pickup_prep_minutes: next }))) setPrepText(String(settings.prepMinutes));
  }

  const dayNames = [0, 1, 2, 3, 4, 5, 6].map(d => t(`sched.day${d}`));
  const hours = settings.hours?.enabled ? summarizeSchedule(settings.hours, dayNames, t("sched.allDayShort")) : [];

  return (
    <div className="tt-section" id="recoger">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("pickupSettings.title")}</h3>
        <span className="tt-muted tt-text-12">{t("pickupSettings.hint")}</span>
      </div>

      {!allowed && <PlanLock feature="pickup" unlocksWith={unlocksWith} isOwner={isOwner} compact />}

      {(allowed || enabled) && (
        <div className="tt-pickup-settings">
          <SettingsToggle
            title={t("pickupSettings.enabled")}
            hint={t("pickupSettings.enabledHint")}
            stateLabel={t(enabled ? "pickupSettings.on" : "pickupSettings.off")}
            checked={enabled}
            disabled={saving || (!allowed && !enabled)}
            onChange={toggle}
          />

          {allowed && (
            <>
              {/* The saved switch, not the one mid-save: the answer is the server's. */}
              {settings.enabled && <PickupShare link={link} intake={intake} />}
              <label className="tt-field tt-ticket-times-field">
                <span className="tt-mod-label">{t("pickupSettings.prep")}</span>
                <input
                  className="tt-input"
                  type="number"
                  min={PICKUP_PREP_MIN}
                  max={PICKUP_PREP_MAX}
                  inputMode="numeric"
                  value={prepText}
                  onChange={e => setPrepText(e.target.value)}
                  onBlur={() => void commitPrep()}
                />
                <span className="tt-muted tt-text-12">{t("pickupSettings.prepHint", { min: PICKUP_PREP_MIN, max: PICKUP_PREP_MAX })}</span>
              </label>

              <div className="tt-field">
                <span className="tt-mod-label">{t("pickupSettings.hours")}</span>
                {hours.length > 0
                  ? hours.map(line => <span key={line} className="tt-text-13">{line}</span>)
                  : <span className="tt-muted tt-text-13">{t("pickupSettings.noHours")}</span>}
                {isOwner ? (
                  <button type="button" className="tt-btn tt-btn-outline tt-btn-sm tt-self-start" disabled={saving} onClick={() => setHoursOpen(true)}>
                    {t("pickupSettings.editHours")}
                  </button>
                ) : (
                  <span className="tt-muted tt-text-12">{t("pickupSettings.ownerHours")}</span>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {isOwner && hoursOpen && (
        <ScheduleDialog
          open
          menuName={t("pickupSettings.title")}
          hint={t("pickupSettings.scheduleHint")}
          schedule={settings.hours}
          onClose={() => setHoursOpen(false)}
          onSave={hours => save({ pickup_hours: hours })}
        />
      )}
    </div>
  );
}
