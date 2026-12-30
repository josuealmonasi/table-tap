"use client";

import Link from "next/link";
import { useState } from "react";
import PlanLock from "@/components/dashboard/plan/PlanLock.react-component";
import QrCard from "@/components/dashboard/tables/QrCard.react-component";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import type { SettingsInput } from "@/hooks/useSettings";
import { useT } from "@/lib/i18n/context";
import { WAITLIST_PHONE_SECONDS, WAITLIST_QR_MODES, type WaitlistQr, type WaitlistQrMode, type WaitlistSettingsView } from "@/lib/waitlist";
import SettingsToggle from "./SettingsToggle.react-component";

interface WaitlistCardProps {
  settings: WaitlistSettingsView;
  restaurantName: string;
  /** The printed QR, once it is on and that is the kind chosen. */
  qr: WaitlistQr | null;
  allowed: boolean;
  unlocksWith: string;
  isOwner: boolean;
  saving: boolean;
  save: (input: Partial<SettingsInput>) => Promise<boolean>;
}

/** The waitlist's switch, and whether its QR is printed or shown by the team. */
export default function WaitlistCard({ settings, restaurantName, qr, allowed, unlocksWith, isOwner, saving, save }: WaitlistCardProps) {
  const t = useT();
  const confirm = useConfirm();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [mode, setMode] = useState(settings.qrMode);
  const [seconds, setSeconds] = useState(settings.phoneSeconds);

  async function toggle(next: boolean): Promise<void> {
    setEnabled(next);
    if (!(await save({ waitlist_enabled: next }))) setEnabled(!next);
  }
  async function choose(next: WaitlistQrMode): Promise<void> {
    const before = mode;
    setMode(next);
    if (!(await save({ waitlist_qr_mode: next }))) setMode(before);
  }
  async function pace(next: number): Promise<void> {
    const before = seconds;
    setSeconds(next);
    if (!(await save({ waitlist_phone_seconds: next }))) setSeconds(before);
  }
  function paceLabel(value: number): string {
    const n = Math.floor(value / 60);
    if (n === 0) return t("waitlist.paceSeconds", { s: value });
    if (value % 60 > 0) return t(n === 1 ? "waitlist.paceMinuteHalf" : "waitlist.paceMinutesHalf", { n });
    return t(n === 1 ? "waitlist.paceMinute" : "waitlist.paceMinutes", { n });
  }
  async function renew(): Promise<void> {
    if (await confirm({ title: t("waitlist.renewTitle"), message: t("waitlist.renewMsg"), confirmLabel: t("waitlist.renew"), danger: true })) {
      await save({ waitlist_renew: true });
    }
  }

  return (
    <div className="tt-section" id="waitlist">
      <div className="tt-section-head">
        <h3 className="tt-serif tt-m-0">{t("waitlist.heading")}</h3>
        <span className="tt-muted tt-text-12">{t("waitlist.settingsHint")}</span>
      </div>
      {!allowed && <PlanLock feature="waitlist" unlocksWith={unlocksWith} isOwner={isOwner} compact />}
      {(allowed || enabled) && (
        <div className="tt-pickup-settings">
          <SettingsToggle
            title={t("waitlist.enable")}
            hint={t("waitlist.enableHint")}
            checked={enabled}
            disabled={saving || (!allowed && !enabled)}
            onChange={toggle}
          />
          {allowed && enabled && (
            <>
              <fieldset className="tt-tips-people">
                <legend className="tt-mod-label">{t("waitlist.qrKind")}</legend>
                <div className="tt-wait-tables">
                  {WAITLIST_QR_MODES.map(option => (
                    <label key={option} className="tt-wait-table">
                      <input type="radio" name="waitlist-mode" checked={mode === option} disabled={saving} onChange={() => void choose(option)} />
                      <span>
                        <strong>{t(`waitlist.mode_${option}`)}</strong>
                        <span className="tt-muted tt-block tt-text-12">{t(`waitlist.mode_${option}_hint`)}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {mode === "printed" && qr && (
                <>
                  <QrCard title={restaurantName} subtitle={t("waitlist.qrHelp")} qr={qr} downloadName="waitlist-qr" />
                  <button type="button" className="tt-btn tt-btn-outline tt-btn-sm tt-self-start" disabled={saving} onClick={() => void renew()}>{t("waitlist.renew")}</button>
                </>
              )}
              <label className="tt-field">
                <span className="tt-mod-label">{t("waitlist.pace")}</span>
                <select className="tt-input" value={seconds} disabled={saving} onChange={e => void pace(Number(e.target.value))}>
                  {WAITLIST_PHONE_SECONDS.map(value => <option key={value} value={value}>{paceLabel(value)}</option>)}
                </select>
                <span className="tt-muted tt-text-12">{t("waitlist.paceHint")}</span>
              </label>
              <Link className="tt-btn tt-btn-outline tt-btn-sm tt-self-start" href="/dashboard/waitlist">{t("waitlist.goList")}</Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
