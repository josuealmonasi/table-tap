"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useT } from "@/lib/i18n/context";
import { rememberCard, rememberDeclined, shouldOffer } from "@/lib/loyalty/device";
import type { CardFace } from "@/lib/loyalty/face";
import type { QrGrid } from "@/lib/loyalty/qr-grid";
import CardDownload from "@/components/loyalty/CardDownload";
import type { LoyaltyOfferInfo } from "@/lib/loyalty/offer";
import { ladderLines } from "@/lib/loyalty/ladder";
import { rewardsPath } from "@/lib/loyalty/code";
import CardEmailFields from "@/components/loyalty/CardEmailFields.react-component";
import { SEP } from "@/lib/separator";

interface LoyaltyOfferProps {
  offer: LoyaltyOfferInfo;
  /** The diner opened it from the menu: shown whatever this phone said before,
   *  and with no "don't ask again", because nobody asked them. */
  asked?: boolean;
}

/**
 * "Junta visitas": offered once the diner has paid, and only to a phone that
 * has neither made a card here nor said "no volver a preguntar". Saying yes
 * makes the card and hands over the image; "ahora no" asks again next time,
 * and the box makes it the last time.
 */
export default function LoyaltyOffer({ offer, asked = false }: LoyaltyOfferProps) {
  const t = useT();
  const pathname = usePathname();
  // Read after mount: the server has no localStorage, and deciding there would
  // flash the offer at a phone that already has a card.
  const [open, setOpen] = useState(asked);
  const [dontAsk, setDontAsk] = useState(false);
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState<{ face: CardFace; qr: QrGrid; email?: "submitted" | "failed" } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!asked) setOpen(shouldOffer(offer.restaurantId));
  }, [offer.restaurantId, asked]);

  async function create(): Promise<void> {
    if (busy || (email.trim() && !consent)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/loyalty/card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restaurantId: offer.restaurantId, pass: offer.pass, ...(email.trim() ? { email: email.trim(), consent } : {}) }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      rememberCard(offer.restaurantId, data.code);
      setCard({ face: data.face, qr: data.qr, email: data.email });
    } catch {
      setError(t("done.networkError"));
    } finally {
      setBusy(false);
    }
  }

  function notNow(): void {
    if (dontAsk) rememberDeclined(offer.restaurantId);
    setOpen(false);
  }

  // On the page it is a card of its own; in the menu's sheet the sheet is
  // already the frame, and a bordered box inside it is a frame in a frame.
  const frame = asked ? "tt-loyalty-offer tt-loyalty-offer-sheet" : "tt-card tt-loyalty-offer";

  if (card) {
    return (
      <section className={frame} aria-live="polite">
        <strong>{t("loyaltyOffer.ready")}</strong>
        <p className="tt-muted" style={{ margin: 0 }}>{t("loyaltyOffer.saveHint")}</p>
        {card.email && <p className="tt-muted">{t(card.email === "submitted" ? "cardEmail.pending" : "cardEmail.failed")}</p>}
        <CardDownload face={card.face} qr={card.qr} />
        {/* The same size as the save hint above it, centred under the card. */}
        <Link className="tt-accent" style={{ fontSize: 12, textAlign: "center", alignSelf: "center" }}
          href={rewardsPath(card.face.printedCode.replace(/-/g, ""), pathname)}>
          {t("loyaltyOffer.checkLater")}
        </Link>
      </section>
    );
  }
  if (!open) return null;

  return (
    <section className={frame}>
      <strong>{t("loyaltyOffer.title", { name: offer.restaurantName })}</strong>
      <p className="tt-muted" style={{ margin: 0 }}>
        {t("loyaltyOffer.body", { rewards: ladderLines(offer.steps, t).join(SEP) })}
      </p>
      <CardEmailFields email={email} consent={consent} onEmail={setEmail} onConsent={setConsent} diner optional />
      {error && <p className="tt-field-error" role="alert">{error}</p>}
      <button type="button" className="tt-btn tt-btn-primary" disabled={busy || Boolean(email.trim() && !consent)} onClick={e => { if (e.currentTarget.parentElement?.querySelector("input")?.reportValidity()) void create(); }}>
        {busy ? t("loyaltyOffer.creating") : t("loyaltyOffer.create")}
      </button>
      {!asked && (
        <div className="tt-loyalty-offer-no">
          <label className="tt-check">
            <input type="checkbox" checked={dontAsk} onChange={e => setDontAsk(e.target.checked)} />
            <span>{t("loyaltyOffer.dontAsk")}</span>
          </label>
          <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={notNow}>
            {t("loyaltyOffer.notNow")}
          </button>
        </div>
      )}
    </section>
  );
}
