"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { PASSWORD_MIN } from "@/lib/password";
import { useT } from "@/lib/i18n/context";

/** Sets a new password using the recovery session established by /auth/callback. */
export default function ResetPasswordForm() {
  const t = useT();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [binding, setBinding] = useState<string | null>();

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("binding");
    setBinding(token && /^[a-f0-9]{64}$/.test(token) ? token : null);
  }, []);

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!binding || loading) return;
    if (password !== confirm) {
      setError(t("auth.passwordsMismatch"));
      return;
    }
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/password-reset/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ binding, password }),
      });
      if (response.status === 410) {
        setBinding(null);
        return;
      }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setError(data.error ?? t("auth.unavailable"));
        setLoading(false);
        return;
      }
      // Hard navigate so the server picks up the refreshed session.
      window.location.assign("/dashboard");
    } catch {
      setError(t("auth.unavailable"));
      setLoading(false);
    }
  }

  return (
    <div className="tt-login">
      <div className="container">
        {binding === null ? (
          <div className="tt-login-card">
            <div style={{ fontSize: 32 }}>⌛</div>
            <h1 className="tt-serif" style={{ margin: "var(--tt-space-2) 0 var(--tt-space-1)" }}>
              {t("auth.linkExpired")}
            </h1>
            <p className="tt-muted" style={{ marginTop: 0 }}>
              {t("auth.linkInvalid")}
            </p>
            <p className="tt-muted" style={{ fontSize: 13, marginTop: "var(--tt-space-5)" }}>
              <Link href="/forgot-password" className="tt-accent">
                {t("auth.requestNewLink")}
              </Link>
            </p>
          </div>
        ) : (
          <form className="tt-login-card" onSubmit={handleSubmit}>
            <div style={{ fontSize: 32 }}>🔒</div>
            <h1 className="tt-serif" style={{ margin: "var(--tt-space-2) 0 var(--tt-space-1)" }}>
              {t("auth.chooseNewTitle")}
            </h1>
            <p className="tt-muted" style={{ marginTop: 0 }}>
              {t("auth.chooseNewSub")}
            </p>

            <input
              className="tt-input"
              type="password"
              placeholder={t("auth.newPasswordPlaceholder")}
              autoComplete="new-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              style={{ marginBottom: "var(--tt-space-3)" }}
              minLength={PASSWORD_MIN}
              required
            />
            <input
              className="tt-input"
              type="password"
              placeholder={t("auth.confirmPasswordPlaceholder")}
              autoComplete="new-password"
              value={confirm}
              onChange={e => setConfirm(e.target.value)}
              style={{ marginBottom: "var(--tt-space-3)" }}
              minLength={PASSWORD_MIN}
              required
            />
            <button
              className="tt-btn tt-btn-primary"
              style={{ width: "100%" }}
              disabled={
                password.length < PASSWORD_MIN ||
                confirm.length < PASSWORD_MIN ||
                loading ||
                !binding
              }
              type="submit"
            >
              {loading ? t("auth.saving") : t("auth.updatePassword")}
            </button>

            {error && <p className="tt-field-error">{error}</p>}
          </form>
        )}
      </div>
    </div>
  );
}
