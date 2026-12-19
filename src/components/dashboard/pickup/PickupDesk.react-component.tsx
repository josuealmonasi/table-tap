"use client";

import { useState } from "react";
import { useLocale, useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { dateLocale } from "@/lib/format";
import { SEP } from "@/lib/separator";
import { noShowDueAt, type DeskPickup } from "@/lib/pickup-desk";
import { usePickupDesk } from "@/hooks/usePickupDesk";
import PickupNoShowDialog from "./PickupNoShowDialog.react-component";

interface PickupDeskProps {
  restaurantId: string;
  timeZone: string;
  /** Owner or manager: may record a no-show after the grace. */
  canDecideNoShow?: boolean;
}

/**
 * Order-ahead pickups at the counter: paid, being made or ready, by the
 * reference the customer reads out. "Entregar" hands a ready one over; a
 * manager records a no-show once the 30-minute grace has passed. Nothing
 * shows while there is nothing to hand over.
 */
export default function PickupDesk({ restaurantId, timeZone, canDecideNoShow = false }: PickupDeskProps) {
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const { pickups, failed, refresh, drop } = usePickupDesk(restaurantId);
  const [busy, setBusy] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<DeskPickup | null>(null);
  const time = (iso: string) => new Date(iso).toLocaleTimeString(dateLocale(locale), { hour: "2-digit", minute: "2-digit", timeZone });

  async function handOver(pickup: DeskPickup): Promise<void> {
    setBusy(pickup.orderId);
    try {
      const res = await fetch("/api/pickups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref: pickup.ref }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        drop(pickup.orderId);
        toast(t(data.replay ? "pickupDesk.alreadyHanded" : "pickupDesk.handedOver", { ref: pickup.ref }));
      } else {
        toast(data.error ?? t("done.networkError"), "error");
        void refresh();
      }
    } catch {
      toast(t("done.networkError"), "error");
    } finally {
      setBusy(null);
    }
  }

  if (failed) {
    return (
      <div className="tt-pickup-desk" role="alert">
        <p className="tt-m-0">{t("pickupDesk.loadFailed")}</p>
        <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" onClick={() => void refresh()}>
          {t("pickupDesk.retry")}
        </button>
      </div>
    );
  }
  if (pickups.length === 0) return null;
  const now = Date.now();
  return (
    <section className="tt-pickup-desk" aria-label={t("pickupDesk.title")}>
      <strong className="tt-pickup-desk-title">{t("pickupDesk.title")}</strong>
      <ul className="tt-pickup-desk-list">
        {pickups.map(pickup => {
          const due = noShowDueAt(pickup);
          const ready = pickup.status === "ready";
          return (
            <li key={pickup.orderId} className="tt-pickup-desk-row">
              <div className="tt-pickup-desk-who">
                <span className="tt-pos-pickup-code">{pickup.ref}</span>
                {pickup.name && <span className="tt-pickup-desk-name">{pickup.name}</span>}
                <span className={`tt-status-badge ${ready ? "tt-pickup-ready" : "tt-pickup-badge"}`}>
                  {t(ready ? "pickupDesk.ready" : "pickupDesk.preparing")}
                </span>
                <span className="tt-muted tt-text-13">
                  {t("pickupDesk.due", { time: time(pickup.promisedAt) })}{SEP}{t("pickupDesk.dishes", { n: pickup.dishes })}
                </span>
                {pickup.noticeUncertain && <span className="tt-muted tt-text-13">{t("pickupDesk.noticeUncertain")}</span>}
              </div>
              {ready && (
                <div className="tt-pickup-desk-actions">
                  {canDecideNoShow && due && due.getTime() <= now && (
                    <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={busy !== null}
                      onClick={() => setDeciding(pickup)}>
                      {t("pickupDesk.noShow")}
                    </button>
                  )}
                  <button type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={busy !== null}
                    aria-label={t("pickupDesk.handOverLabel", { ref: pickup.ref, name: pickup.name ?? "" })}
                    onClick={() => void handOver(pickup)}>
                    {t("pickupDesk.handOver")}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {deciding && (
        <PickupNoShowDialog
          pickup={deciding}
          onClose={() => setDeciding(null)}
          onDecided={() => { drop(deciding.orderId); setDeciding(null); }}
        />
      )}
    </section>
  );
}
