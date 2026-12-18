"use client";

import { useEffect, useState } from "react";
import { useLocale, useT } from "@/lib/i18n/context";
import { summarizeSchedule } from "@/lib/menu-schedule";
import { pickupEta } from "@/lib/pickup-mode";
import { SEP } from "@/lib/separator";
import type { PickupState } from "@/hooks/usePickupMode";

interface PickupDetailsProps {
  pickup: PickupState;
  /** The restaurant's clock: hours and the ready time are told in it. */
  timeZone?: string;
}

/**
 * Everything a diner should know before paying for a pickup: when the
 * restaurant takes them, roughly when this one will be ready, the optional
 * ways to be told, what happens if nobody comes, and how long the details
 * are kept. The name is the cart's own field, above this.
 */
export default function PickupDetails({ pickup, timeZone }: PickupDetailsProps) {
  const t = useT();
  const { locale } = useLocale();
  const tag = locale === "en" ? "en-US" : "es-MX";
  // The quote moves with the clock while the cart is open; computed after
  // mount so the server's render and the phone's agree.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const dayNames = [0, 1, 2, 3, 4, 5, 6].map(d => t(`sched.day${d}`));
  const hours = pickup.offer.hours ? summarizeSchedule(pickup.offer.hours, dayNames, t("sched.allDayShort")) : [];

  return (
    <div className="tt-pickup-details">
      {hours.length > 0 && (
        <p className="tt-muted tt-m-0 tt-text-13">{t("pickupOrder.hours", { hours: hours.join(SEP) })}</p>
      )}
      {now && (
        <p className="tt-m-0 tt-text-14" role="status">
          <strong>{t("pickupOrder.eta", { time: pickupEta(now, pickup.offer.prepMinutes, timeZone, tag) })}</strong>
        </p>
      )}

      <label className="tt-field">
        <span className="tt-mod-label">{t("pickupReady.emailLabel")}</span>
        <input
          className="tt-input"
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={254}
          value={pickup.email}
          onChange={e => pickup.setEmail(e.target.value)}
        />
        <span className="tt-muted tt-text-12">{t("pickupReady.emailHint")}</span>
      </label>

      <label className="tt-field">
        <span className="tt-mod-label">{t("pickupReady.phoneLabel")}</span>
        <input
          className="tt-input"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          maxLength={20}
          value={pickup.phone}
          onChange={e => pickup.setPhone(e.target.value)}
        />
        <span className="tt-muted tt-text-12">{t("pickupReady.phoneHint")}</span>
      </label>

      <p className="tt-muted tt-m-0 tt-text-12" role="note">{t("pickupOrder.noShow")}</p>
      <p className="tt-muted tt-m-0 tt-text-12">{t("pickupReady.privacy")}</p>
    </div>
  );
}
