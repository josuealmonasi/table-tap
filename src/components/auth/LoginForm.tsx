"use client";

import { useState } from "react";
import Link from "next/link";
import { authErrorKey } from "@/lib/auth-error";
import { createClient } from "@/lib/supabase/client";
import { useT } from "@/lib/i18n/context";

/** Email + password sign in for restaurant staff. Redirects to /dashboard. */
interface LoginFormProps {
  /** A checked place to go after signing in (`safeLoginNext`); the dashboard otherwise. */
  next?: string | null;
}

export default function LoginForm({ next = null }: LoginFormProps) {
  const t = useT();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const { error } = await createClient().auth.signInWithPassword({ email, password });
      if (error) {
        setError(t(authErrorKey(error) ?? "auth.unavailable"));
        setLoading(false);
        return;
      }
      // Hard navigate so the server picks up the fresh auth cookies.
      window.location.assign(next ?? "/signup/complete");
    } catch {
      setError(t("auth.unavailable"));
      setLoading(false);
    }
  }

  return (
    <div className="tt-login">
      <div className="container">
        <form className="tt-login-card" onSubmit={handleSubmit}>
          <div style={{ fontSize: 32 }}>🌸</div>
          <h1 className="tt-serif" style={{ margin: "var(--tt-space-2) 0 var(--tt-space-1)" }}>
            {t("auth.welcomeBack")}
          </h1>
          <p className="tt-muted" style={{ marginTop: 0 }}>
            {t("auth.signInSub")}
          </p>

          <input
            className="tt-input"
            type="email"
            placeholder={t("auth.emailPlaceholder")}
            autoComplete="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            style={{ marginBottom: "var(--tt-space-3)" }}
            required
          />
          <input
            className="tt-input"
            type="password"
            placeholder={t("auth.passwordPlaceholder")}
            autoComplete="current-password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            style={{ marginBottom: "var(--tt-space-3)" }}
            required
          />
          <button
            className="tt-btn tt-btn-primary"
            style={{ width: "100%" }}
            disabled={!email || !password || loading}
            type="submit"
          >
            {loading ? t("auth.signingIn") : t("auth.signIn")}
          </button>

          <p style={{ fontSize: 13, marginTop: "var(--tt-space-3)", marginBottom: 0 }}>
            <Link href="/forgot-password" className="tt-accent">
              {t("auth.forgotPassword")}
            </Link>
          </p>

          {error && <p className="tt-field-error">{error}</p>}

          <p className="tt-muted" style={{ fontSize: 13, marginTop: "var(--tt-space-5)" }}>
            {t("auth.newHere")}{" "}
            <Link href="/signup" className="tt-accent">
              {t("auth.createAccountLink")}
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
