"use client";

import Link from "next/link";
import { useLocale, useT } from "@/lib/i18n/context";
import { normalizeCode } from "@/lib/loyalty/code";
import { useRewardsLookup } from "@/hooks/useRewardsLookup";
import RewardsCard from "./RewardsCard.react-component";
import CardDownload from "@/components/loyalty/CardDownload.react-component";
import { BackIcon } from "@/components/ui/icons.react-component";
import CardEmail from "@/components/loyalty/CardEmail.react-component";
import RewardsSkeleton from "./RewardsSkeleton.react-component";
import WalletButtons from "./WalletButtons.react-component";
import SaldoBalance from "./SaldoBalance.react-component";
import type { SaldoTerms } from "@/components/dashboard/SaldoLoadDialog.react-component";

interface RewardsLookupProps {
  /** The menu the diner came from, already checked to be one (`/r/…`). */
  back?: string | null;
  /** What a customer accepts before a top-up. */
  terms?: SaldoTerms;
  /** How Stripe's page for a top-up was left, when this is the way back from it. */
  topUp?: "loaded" | "cancelled" | null;
}

/** The /rewards page: a code in, where the card stands out. */
export default function RewardsLookup({ back = null, terms, topUp = null }: RewardsLookupProps) {
  const t = useT();
  const { locale } = useLocale();
  const { code, setCode, card, busy, error, notice, saveAgain, forget, showSave, another, submit, reload } = useRewardsLookup();
  const backHref = back ?? (card ? `/r/${card.restaurant.id}` : null);

  const topUpNotice = topUp && (
    <div className={topUp === "loaded" ? "tt-rewards-notice" : "tt-muted tt-mb-2"} role="status">
      <p className="tt-m-0">{t(topUp === "loaded" ? "cardSaldo.paid" : "cardSaldo.cancelled")}</p>
      {topUp === "loaded" && card && (
        <button type="button" className="tt-btn tt-btn-outline tt-btn-sm tt-mt-2" onClick={reload}>{t("cardSaldo.refresh")}</button>
      )}
    </div>
  );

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
            {topUpNotice}
            <RewardsCard card={card} locale={locale} />
            {card.saldo && terms && (
              <SaldoBalance key={card.face.printedCode} saldo={card.saldo} restaurantId={card.restaurant.id}
                code={normalizeCode(card.face.printedCode)!} view={card.view} terms={terms} onReload={reload} />
            )}
            {card.canDelete
              ? <CardEmail key={card.face.printedCode} diner code={normalizeCode(card.face.printedCode)!}
                initialEmail={card.email} initialPending={card.emailPending} />
              : <p className="tt-muted">{t("cardEmail.ownerRequired")}</p>}
            {error && <p className="tt-field-error" role="alert">{error}</p>}
            {card.wallet && card.view && <WalletButtons view={card.view} wallet={card.wallet} />}
            {saveAgain ? (
              <div className="tt-mt-4">
                <CardDownload face={card.face} qr={card.qr} />
              </div>
            ) : card.saveAgain ? (
              <div className="tt-rewards-resave" role="status">
                <p>{t("rewards.saveAgainBody")}</p>
                <button type="button" className="tt-btn tt-btn-primary tt-w-full" onClick={showSave}>
                  {t("rewards.saveAgainAction")}
                </button>
              </div>
            ) : (
              <button type="button" className="tt-btn tt-btn-outline tt-mt-4 tt-w-full" onClick={showSave}>
                {t("loyaltyOffer.downloadAgain")}
              </button>
            )}
            <button
              type="button"
              className="tt-btn tt-btn-outline tt-mt-2 tt-w-full"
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
            {topUpNotice}
            <h1 className="tt-serif tt-m-0 tt-mt-2 tt-mb-1">
              {t("rewards.title")}
            </h1>
            <p className="tt-muted tt-mt-0">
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
            <button className="tt-btn tt-btn-primary tt-mt-4 tt-w-full" type="submit" disabled={busy}>
              {busy ? t("rewards.checking") : t("rewards.check")}
            </button>
            <p className="tt-muted tt-text-13 tt-auth-foot">
              {t("rewards.noData")}
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
