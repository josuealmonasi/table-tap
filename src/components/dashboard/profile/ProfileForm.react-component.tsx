"use client";

import { useCallback, useState } from "react";
import { useProfile } from "@/hooks/useProfile";
import { useT } from "@/lib/i18n/context";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import MyTips from "@/components/dashboard/tips/MyTips.react-component";
import type { MyTip } from "@/lib/tip-split";
import SettingsToggle from "@/components/dashboard/settings/SettingsToggle.react-component";

interface ProfileFormProps {
  userId: string;
  initialName: string;
  initialEmail: string;
  initialDigest: boolean | null;
  initialWeekly: boolean | null;
  /** This person's own tips; empty when their restaurant shares none here. */
  tips?: MyTip[];
  timeZone?: string;
  saveDigestAction: (enabled: boolean) => Promise<boolean>;
  saveWeeklyAction: (enabled: boolean) => Promise<boolean>;
}

/** The user's own profile: name, login email, and a password change. */
export default function ProfileForm({
  userId,
  initialName,
  initialEmail,
  initialDigest,
  initialWeekly,
  tips = [],
  timeZone = "America/Mexico_City",
  saveDigestAction,
  saveWeeklyAction,
}: ProfileFormProps) {
  const t = useT();
  const { saving, saveName, saveEmail, savePassword, savePreference } = useProfile(userId);
  const [digest, setDigest] = useState(initialDigest);
  const [weekly, setWeekly] = useState(initialWeekly);
  const [name, setName] = useState(initialName);
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mismatch, setMismatch] = useState(false);

  const handleDigest = useCallback(async (next: boolean): Promise<void> => {
    if (await savePreference(saveDigestAction, next)) setDigest(next);
  }, [savePreference, saveDigestAction]);
  const handleWeekly = useCallback(async (next: boolean): Promise<void> => {
    if (await savePreference(saveWeeklyAction, next)) setWeekly(next);
  }, [savePreference, saveWeeklyAction]);

  async function handleDetails(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (name.trim() !== initialName) await saveName(name);
    if (email.trim() && email.trim() !== initialEmail) await saveEmail(email.trim());
  }

  async function handlePassword(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (password !== confirm) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    if (await savePassword(password)) {
      setPassword("");
      setConfirm("");
    }
  }

  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb
            trail={[
              { labelKey: "nav.dashboard", href: "/dashboard" },
              { labelKey: "nav.profile" },
            ]}
          />
        </header>

        <div className="tt-section tt-profile-section">
          <div className="tt-section-head">
            <h3 className="tt-serif tt-m-0">
              {t("dash.profileDetails")}
            </h3>
            <span className="tt-muted tt-text-12">
              {t("dash.profileNameHint")}
            </span>
          </div>

          <form className="tt-prodform" onSubmit={handleDetails}>
            <label className="tt-field">
              <span className="tt-mod-label">{t("dash.fullName")}</span>
              <input
                className="tt-input"
                placeholder={t("dash.yourName")}
                value={name}
                onChange={e => setName(e.target.value)}
              />
            </label>
            <label className="tt-field">
              <span className="tt-mod-label">{t("dash.email")}</span>
              <input
                className="tt-input"
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                required
              />
            </label>
            <p className="tt-muted tt-text-12 tt-m-0">
              {t("dash.emailChangeHint")}
            </p>
            <div className="tt-prodform-actions">
              <button
                type="submit"
                className="tt-btn tt-btn-primary tt-btn-sm"
                disabled={saving || !email.trim()}
              >
                {saving ? t("common.saving") : t("dash.saveDetails")}
              </button>
            </div>
          </form>
        </div>

        <div className="tt-section tt-profile-section">
          <div className="tt-section-head">
            <h3 className="tt-serif tt-m-0">
              {t("dash.changePassword")}
            </h3>
          </div>

          <form className="tt-prodform" onSubmit={handlePassword}>
            <div className="tt-prodform-row">
              <input
                className="tt-input tt-flex-1"
                type="password"
                placeholder={t("dash.newPassword")}
                minLength={8}
                value={password}
                onChange={e => setPassword(e.target.value)}
                required
              />
            </div>
            <div className="tt-prodform-row">
              <input
                className="tt-input tt-flex-1"
                type="password"
                placeholder={t("dash.repeatPassword")}
                minLength={8}
                value={confirm}
                onChange={e => setConfirm(e.target.value)}
                required
              />
            </div>
            {mismatch && (
              <p className="tt-accent tt-text-13 tt-m-0">
                {t("dash.passwordMismatch")}
              </p>
            )}
            <div className="tt-prodform-actions">
              <button
                type="submit"
                className="tt-btn tt-btn-primary tt-btn-sm"
                disabled={saving}
              >
                {saving ? t("common.saving") : t("dash.updatePassword")}
              </button>
            </div>
          </form>
        </div>

        {digest !== null && <div className="tt-section tt-profile-section">
          <SettingsToggle title={t("digest.preference")} hint={t("digest.preferenceHint")}
            checked={digest} onChange={handleDigest} disabled={saving} />
          {weekly !== null && <SettingsToggle title={t("weeklyReport.preference")} hint={t("weeklyReport.preferenceHint")}
            checked={weekly} onChange={handleWeekly} disabled={saving} />}
        </div>}

        {tips.length > 0 && <MyTips tips={tips} timeZone={timeZone} />}
      </div>
    </div>
  );
}
