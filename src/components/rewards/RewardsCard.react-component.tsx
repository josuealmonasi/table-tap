"use client";

import { useT } from "@/lib/i18n/context";
import type { Standing } from "@/lib/loyalty/standing";
import type { CardFace } from "@/lib/loyalty/face";
import type { QrGrid } from "@/lib/loyalty/qr-grid";
import type { CardSaldo } from "@/lib/saldo/card-balance";
import { nextStep } from "@/lib/loyalty/next-step";
import { dateLocale } from "@/lib/format";
import LadderSteps from "@/components/loyalty/LadderSteps.react-component";
import { SEP } from "@/lib/separator";

/** The card's standing and whether this browser can delete it. */
export interface CardStanding {
  canDelete: boolean;
  emailPending?: boolean;
  email?: string | null;
  face: CardFace;
  qr: QrGrid;
  restaurant: { id: string; name: string; logo: string | null; logo_url: string | null };
  active: boolean;
  /** The program's rewards when they differ from the card's: the next round's. */
  upcoming: { visits: number; reward: string }[] | null;
  /** The saved picture lists rewards the card no longer has. */
  saveAgain: boolean;
  /** Its rewards included: the ladder is `standing.steps`. */
  standing: Standing;
  memberSince: string;
  lastVisit: string | null;
  redeemed: { day: string; reward: string }[];
  /** The handle this page reopens the card by (`#v=`), also the wallet routes'. */
  view?: string;
  /** Present only when a wallet is configured and the restaurant offers it. */
  wallet?: { apple: boolean; google: boolean };
  /** Present only with a Saldo balance, or where one can be started. */
  saldo?: CardSaldo;
}

interface RewardsCardProps {
  card: CardStanding;
  locale: string;
}

/** A calendar day, in the diner's language. The day is the restaurant's, so no zone shifts it. */
function dayLabel(day: string, locale: string): string {
  return new Intl.DateTimeFormat(dateLocale(locale), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));
}

export default function RewardsCard({ card, locale }: RewardsCardProps) {
  const t = useT();
  const { standing: s } = card;
  const next = nextStep(s);
  // The visits a reward lands on, marked on the row of dots.
  const landings = new Set(s.steps.length > 1 ? s.steps.map(step => step.visits) : []);
  const nextLine = t(next.key, next.vars);

  return (
    <div className="tt-rewards">
      <div className="tt-rewards-head">
        {card.restaurant.logo_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- the restaurant's own upload, any host
          <img className="tt-rewards-logo" src={card.restaurant.logo_url} alt="" />
        ) : (
          <span className="tt-rewards-logo" aria-hidden="true">
            {card.restaurant.logo ?? "🍽️"}
          </span>
        )}
        <h1 className="tt-serif tt-rewards-name">{card.restaurant.name}</h1>
      </div>

      <p className="tt-rewards-count">{t("rewards.visitsOf", { visits: s.visits, goal: s.goal })}</p>
      <div className="tt-rewards-dots" role="img" aria-label={t("rewards.visitsOf", { visits: s.visits, goal: s.goal })}>
        {Array.from({ length: s.goal }, (_, i) => (
          <span
            key={i}
            className={`tt-rewards-dot${i < s.visits ? " tt-rewards-dot-on" : ""}${landings.has(i + 1) ? " tt-rewards-dot-step" : ""}`}
          />
        ))}
      </div>
      <LadderSteps standing={s} />
      {card.upcoming && (
        <div className="tt-rewards-upcoming" role="note">
          <strong>{t("rewards.upcomingTitle")}</strong>
          <ul className="tt-ladder">
            {card.upcoming.map(step => (
              <li key={step.visits} className="tt-ladder-step tt-ladder-ahead">
                <span className="tt-ladder-visits">{t("ladder.visits", { n: step.visits })}</span>
                <span className="tt-ladder-reward">{step.reward || t("ladder.noReward")}</span>
              </li>
            ))}
          </ul>
          <p className="tt-muted">{t("rewards.upcomingWhen")}</p>
        </div>
      )}

      {s.ready && <p className="tt-rewards-ready">{t("rewards.ready")}</p>}
      <p className="tt-rewards-next">{nextLine}</p>
      {!card.active && <p className="tt-rewards-paused">{t("rewards.paused")}</p>}

      <p className="tt-muted tt-rewards-meta">
        {card.lastVisit ? t("rewards.lastVisit", { date: dayLabel(card.lastVisit, locale) }) : null}
        {card.lastVisit ? " · " : null}
        {t("rewards.memberSince", { date: dayLabel(card.memberSince, locale) })}
      </p>

      {card.redeemed.length > 0 && (
        <div className="tt-rewards-history">
          <h2 className="tt-rewards-history-title">{t("rewards.redeemedTitle")}</h2>
          <ul>
            {card.redeemed.map((r, i) => (
              <li key={i}>
                {dayLabel(r.day, locale)}
                {r.reward ? `${SEP}${r.reward}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
