"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useLocale, useT } from "@/lib/i18n/context";
import { formatCode, normalizeCode } from "@/lib/loyalty/code";
import { forgetDeviceCode } from "@/lib/loyalty/device";
import RewardsCard, { type CardStanding } from "./RewardsCard";
import CardDownload from "@/components/loyalty/CardDownload";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { BackIcon } from "@/components/ui/icons";
import CardEmail from "@/components/loyalty/CardEmail.react-component";
import RewardsSkeleton from "./RewardsSkeleton";

interface RewardsLookupProps {
  /** From the card's QR link, so the camera lands straight on the answer. */
  initialCode?: string;
  /** The menu the diner came from, already checked to be one (`/r/…`). */
  back?: string | null;
}

/** The /rewards page: a code in, where the card stands out. */
export default function RewardsLookup({ initialCode = "", back = null }: RewardsLookupProps) {
  const t = useT();
  const { locale } = useLocale();
  const [code, setCode] = useState(initialCode ? formatCode(normalizeCode(initialCode) ?? initialCode) : "");
  const [card, setCard] = useState<CardStanding | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveAgain, setSaveAgain] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const confirm = useConfirm();

  async function forget(): Promise<void> {
    const normal = card?.canDelete ? normalizeCode(card.face.printedCode) : null;
    if (!normal) return;
    const ok = await confirm({
      title: t("loyaltyOffer.forgetTitle"),
      message: t("loyaltyOffer.forgetBody"),
      confirmLabel: t("loyaltyOffer.forget"),
      danger: true,
    });
    if (!ok) return;
    setError(null);
    try {
      const res = await fetch(`/api/rewards?c=${normal}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      forgetDeviceCode(normal);
      setCard(null);
      setCode("");
      setNotice(t("loyaltyOffer.forgotten"));
    } catch {
      setError(t("done.networkError"));
    }
  }

  const look = useCallback(
    async (typed: string) => {
      const normal = normalizeCode(typed);
      if (!normal) {
        setError(t("rewards.invalid"));
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`/api/rewards?c=${normal}`);
        const data = await res.json();
        if (!res.ok) {
          // No such card any more: the menu's "My card" must stop opening it.
          if (res.status === 404) forgetDeviceCode(normal);
          setCard(null);
          setError(data.error ?? t("apiErr.generic"));
        } else {
          setCard(data as CardStanding);
        }
      } catch {
        setError(t("done.networkError"));
      } finally {
        setBusy(false);
      }
    },
    [t],
  );

  // The way back to the menu: the one they came from, or the card's own
  // restaurant once it is known. There used to be none but the browser's.
  const backHref = back ?? (card ? `/r/${card.restaurant.id}` : null);

  /**
   * The diner is keeping the picture again. Remembered on the card so the page
   * stops asking; a miss only means it may ask once more, so nothing waits on it.
   */
  function showSave(): void {
    setSaveAgain(true);
    const normal = normalizeCode(card?.face.printedCode ?? "");
    if (normal) void fetch(`/api/rewards?c=${normal}`, { method: "PATCH" }).catch(() => undefined);
  }

  // The QR brought a code: answer at once rather than make them press a button.
  useEffect(() => {
    if (initialCode) void look(initialCode);
  }, [initialCode, look]);

  return (
    <div className="tt-login">
      <div className="container">
        {backHref && (
          <Link href={backHref} className="tt-btn tt-btn-ghost tt-btn-sm tt-rewards-back">
            <BackIcon size={14} weight="bold" aria-hidden="true" />
            {t("rewards.backToMenu")}
          </Link>
        )}
        {busy && !card ? (
          <RewardsSkeleton />
        ) : card ? (
          <div className="tt-login-card">
            <RewardsCard card={card} locale={locale} />
            {card.canDelete
              ? <CardEmail key={card.face.printedCode} diner code={normalizeCode(card.face.printedCode)!}
                initialEmail={card.email} initialPending={card.emailPending} />
              : <p className="tt-muted">{t("cardEmail.ownerRequired")}</p>}
            {error && <p className="tt-field-error" role="alert">{error}</p>}
            {saveAgain ? (
              <div style={{ marginTop: "var(--tt-space-4)" }}>
                <CardDownload face={card.face} qr={card.qr} />
              </div>
            ) : card.saveAgain ? (
              <div className="tt-rewards-resave" role="status">
                <p>{t("rewards.saveAgainBody")}</p>
                <button type="button" className="tt-btn tt-btn-primary" style={{ width: "100%" }} onClick={showSave}>
                  {t("rewards.saveAgainAction")}
                </button>
              </div>
            ) : (
              <button type="button" className="tt-btn tt-btn-ghost" style={{ marginTop: "var(--tt-space-4)", width: "100%" }} onClick={showSave}>
                {t("loyaltyOffer.downloadAgain")}
              </button>
            )}
            <button
              type="button"
              className="tt-btn tt-btn-ghost"
              style={{ marginTop: "var(--tt-space-2)", width: "100%" }}
              onClick={() => {
                setCard(null);
                setCode("");
                setSaveAgain(false);
              }}
            >
              {t("rewards.another")}
            </button>
            {card.canDelete ? (
              <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm tt-rewards-forget" onClick={() => void forget()}>
                {t("loyaltyOffer.forget")}
              </button>
            ) : (
              <p className="tt-muted tt-rewards-forget">{t("rewards.askRestaurantToDelete")}</p>
            )}
          </div>
        ) : (
          <form
            className="tt-login-card"
            onSubmit={e => {
              e.preventDefault();
              void look(code);
            }}
          >
            <h1 className="tt-serif" style={{ margin: "var(--tt-space-2) 0 var(--tt-space-1)" }}>
              {t("rewards.title")}
            </h1>
            <p className="tt-muted" style={{ marginTop: 0 }}>
              {t("rewards.intro")}
            </p>
            {notice && <p className="tt-rewards-notice" role="status">{notice}</p>}
            <label className="tt-mod-label tt-rewards-label" htmlFor="rewards-code">
              {t("rewards.codeLabel")}
            </label>
            <input
              id="rewards-code"
              className="tt-input tt-rewards-code"
              value={code}
              onChange={e => setCode(e.target.value)}
              placeholder="K7QM-3XW9-TB4R"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              inputMode="text"
            />
            {error && (
              <p className="tt-field-error" role="alert">
                {error}
              </p>
            )}
            <button className="tt-btn tt-btn-primary" type="submit" disabled={busy} style={{ marginTop: "var(--tt-space-4)", width: "100%" }}>
              {busy ? t("rewards.checking") : t("rewards.check")}
            </button>
            <p className="tt-muted" style={{ fontSize: 13, marginTop: "var(--tt-space-5)" }}>
              {t("rewards.noData")}
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
