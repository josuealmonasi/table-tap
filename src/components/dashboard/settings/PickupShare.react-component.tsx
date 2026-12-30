"use client";

import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import type { PickupRefusal } from "@/lib/checkout/pickup";

interface PickupShareProps {
  link: string;
  /** Why no pickup can be taken right now; null when it can. */
  intake: PickupRefusal | null;
}

/** "full" and "client" are one customer's refusals: the restaurant is open. */
const STATE: Record<PickupRefusal, string> = {
  off: "offNow",
  paused: "pausedNow",
  closed: "closedNow",
  full: "openNow",
  client: "openNow",
};

/**
 * Whether customers can order to collect right now, and the link they do it
 * from. A switch that says on while the checkout refuses is a promise the
 * system does not keep, and "from your link" is no use to an owner who has
 * never been shown it.
 */
export default function PickupShare({ link, intake }: PickupShareProps): React.JSX.Element {
  const t = useT();
  const toast = useToast();

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      toast(t("pickupSettings.copied"));
    } catch {
      toast(t("pickupSettings.copyFailed"), "error");
    }
  }

  return (
    <>
      <p className={intake === "off" ? "tt-hint tt-hint-row" : `tt-m-0 tt-text-13 ${intake ? "tt-muted" : "tt-save"}`}>
        {t(`pickupSettings.${intake ? STATE[intake] : "openNow"}`)}
      </p>
      <div className="tt-field">
        <span className="tt-mod-label">{t("pickupSettings.link")}</span>
        <a className="tt-qr-url tt-muted" href={link} target="_blank" rel="noreferrer">{link}</a>
        <span className="tt-muted tt-text-12">{t("pickupSettings.linkHint")}</span>
        <button type="button" className="tt-btn tt-btn-outline tt-btn-sm tt-self-start" onClick={() => void copy()}>
          {t("pickupSettings.copy")}
        </button>
      </div>
    </>
  );
}
