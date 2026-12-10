"use client";

import Link from "next/link";
import { useLocale, useT } from "@/lib/i18n/context";
import { normalizeCode } from "@/lib/loyalty/code";
import { useRewardsLookup } from "@/hooks/useRewardsLookup";
import RewardsCard from "./RewardsCard";
import CardDownload from "@/components/loyalty/CardDownload";
import { BackIcon } from "@/components/ui/icons";
import CardEmail from "@/components/loyalty/CardEmail.react-component";
import RewardsSkeleton from "./RewardsSkeleton";
import WalletButtons from "./WalletButtons";

interface RewardsLookupProps {
  /** The menu the diner came from, already checked to be one (`/r/…`). */
  back?: string | null;
}

/** The /rewards page: a code in, where the card stands out. */
export default function RewardsLookup({ back = null }: RewardsLookupProps) {
  const t = useT();
  const { locale } = useLocale();
  const { code, setCode, card, busy, error, notice, saveAgain, forget, showSave, another, submit } = useRewardsLookup();
  const backHref = back ?? (card ? `/r/${card.restaurant.id}` : null);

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
            {card.wallet && card.view && <WalletButtons view={card.view} wallet={card.wallet} />}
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
              <button type="button" className="tt-btn tt-btn-outline" style={{ marginTop: "var(--tt-space-4)", width: "100%" }} onClick={showSave}>
                {t("loyaltyOffer.downloadAgain")}
              </button>
            )}
            <button
              type="button"
              className="tt-btn tt-btn-outline"
              style={{ marginTop: "var(--tt-space-2)", width: "100%" }}
              onClick={another}
            >
              {t("rewards.another")}
            </button>
            {card.canDelete ? (
              <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm tt-rewards-forget" onClick={() => void forget()}>
                {t("loyaltyOffer.forget")}
              </button>
            ) : (
              <p className="tt-muted tt-rewards-note">{t("rewards.askRestaurantToDelete")}</p>
            )}
          </div>
        ) : (
          <form
            className="tt-login-card"
            onSubmit={e => {
              e.preventDefault();
              void submit();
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
