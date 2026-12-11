"use client";

import { useState } from "react";
import Link from "next/link";
import { useT } from "@/lib/i18n/context";

/** Requests a password-reset email. Never reveals whether the email exists. */
export default function ForgotPasswordForm() {
  const t = useT();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setLoading(true);
    // The server sends the mail and gives every address the same answer, so
    // nothing here can tell whether an account exists.
    setError(null);
    try {
      const res = await fetch("/api/password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null) as { error?: string } | null;
        setError(data?.error ?? t("auth.unavailable"));
        return;
      }
      setSent(true);
    } catch {
      setError(t("auth.unavailable"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="tt-login">
      <div className="container">
        {sent ? (
          <div className="tt-login-card">
            <div className="tt-login-icon">📬</div>
            <h1 className="tt-serif tt-login-title">
              {t("auth.checkEmail")}
            </h1>
            <p className="tt-muted tt-mt-0">
              {t("auth.resetSentBefore")}
              <strong>{email.trim()}</strong>
              {t("auth.resetSentAfter")}
            </p>
            <p className="tt-muted tt-login-foot">
              <Link href="/login" className="tt-accent">
                {t("auth.backToSignIn")}
              </Link>
            </p>
          </div>
        ) : (
          <form className="tt-login-card" onSubmit={handleSubmit}>
            <div className="tt-login-icon">🔑</div>
            <h1 className="tt-serif tt-login-title">
              {t("auth.resetTitle")}
            </h1>
            <p className="tt-muted tt-mt-0">
              {t("auth.resetSub")}
            </p>

            <input
              className="tt-input tt-mb-3"
              type="email"
              placeholder={t("auth.emailPlaceholder")}
              autoComplete="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              required
            />
            {error && <p className="tt-field-error" role="alert">{error}</p>}
            <button
              className="tt-btn tt-btn-primary tt-w-full"
              disabled={!email.trim() || loading}
              type="submit"
            >
              {loading ? t("auth.sending") : t("auth.sendResetLink")}
            </button>

            <p className="tt-muted tt-login-foot">
              {t("auth.rememberedIt")}{" "}
              <Link href="/login" className="tt-accent">
                {t("auth.signIn")}
              </Link>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
