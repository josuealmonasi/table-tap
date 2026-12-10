"use client";

import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n/context";

interface WalletButtonsProps {
  /** The card's view handle: the routes find the card by it, never by its code. */
  view: string;
  wallet: { apple: boolean; google: boolean };
}

type Platform = "ios" | "android" | "other";

function platformOf(userAgent: string): Platform {
  if (/iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/.test(userAgent) && typeof document !== "undefined" && "ontouchend" in document)) {
    return "ios";
  }
  return /Android/i.test(userAgent) ? "android" : "other";
}

/** Which buttons this phone gets: iPhone Apple, Android Google, a computer both. */
export function walletsFor(platform: Platform, wallet: WalletButtonsProps["wallet"]): { apple: boolean; google: boolean } {
  return {
    apple: wallet.apple && platform !== "android",
    google: wallet.google && platform !== "ios",
  };
}

/**
 * "Add to Apple Wallet" / "Add to Google Wallet", beside the card's picture.
 *
 * Plain links: the phone navigates to the route, which answers with the pass
 * (Safari opens a .pkpass itself) or sends it on to Google. A pass that could
 * not be made comes back here as `?wallet=failed`, said once, then cleared.
 */
export default function WalletButtons({ view, wallet }: WalletButtonsProps) {
  const t = useT();
  const [platform, setPlatform] = useState<Platform>("other");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setPlatform(platformOf(navigator.userAgent));
    const url = new URL(window.location.href);
    if (url.searchParams.get("wallet") === "failed") {
      setFailed(true);
      url.searchParams.delete("wallet");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, []);

  const shown = walletsFor(platform, wallet);
  if (!shown.apple && !shown.google) return null;
  const query = `?view=${encodeURIComponent(view)}`;
  return (
    <div className="tt-wallet-buttons">
      {shown.apple && (
        <a className="tt-btn tt-wallet-btn" href={`/api/rewards/wallet/apple${query}`}>{t("wallet.addApple")}</a>
      )}
      {shown.google && (
        <a className="tt-btn tt-wallet-btn" href={`/api/rewards/wallet/google${query}`}>{t("wallet.addGoogle")}</a>
      )}
      {failed && <p className="tt-field-error" role="alert">{t("wallet.failed")}</p>}
    </div>
  );
}
