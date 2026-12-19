// ============================================================================
// Which wallets a restaurant offers, and a card as a wallet draws it.
//
// SERVER-ONLY: reads with the secret key. Two gates, both required:
//   1. the deployment has the wallet's credentials (`config.ts`), and
//   2. the restaurant's plan includes the visit card, the program is running
//      and its "Tarjeta en Wallet" switch (`loyalty_programs.wallet_enabled`,
//      off by default) is on.
// Gate 1 is asked first and without the database, so a deployment with no
// credentials never reads `wallet_enabled` at all.
// ============================================================================
import { createAdminClient } from "@/lib/supabase/admin";
import { getPlan } from "@/lib/plan-server";
import { can } from "@/lib/plan";
import type { Locale } from "@/lib/i18n";
import { cardFace } from "@/lib/loyalty/face";
import { cardLabel } from "@/lib/loyalty/credential";
import { CARD_COLUMNS, cardState, programOf, type CardRow } from "@/lib/loyalty/server";
import { anyWallet, configuredWallets, type WalletKinds } from "./config";
import type { WalletCard } from "./pass-text";
import type { PassImages } from "./apple-pass";

export const NO_WALLETS: WalletKinds = { apple: false, google: false };

/** The restaurant's switch, under a plan with the card and a running program. */
export async function walletSwitchOn(restaurantId: string): Promise<boolean> {
  const plan = await getPlan(restaurantId);
  if (!plan || !can(plan.limits, "loyalty")) return false;
  const { data, error } = await createAdminClient()
    .from("loyalty_programs").select("active, wallet_enabled").eq("restaurant_id", restaurantId).maybeSingle();
  return !error && data?.active === true && data.wallet_enabled === true;
}

/** Lealtad's switch as saved, for its own screen; null when it cannot be read. */
export async function walletSwitchSaved(restaurantId: string): Promise<boolean | null> {
  const { data, error } = await createAdminClient()
    .from("loyalty_programs").select("wallet_enabled").eq("restaurant_id", restaurantId).maybeSingle();
  return error || !data ? null : data.wallet_enabled === true;
}

/** The wallets a diner of this restaurant may add a card to right now. */
export async function walletOffer(restaurantId: string): Promise<WalletKinds> {
  const configured = configuredWallets();
  if (!anyWallet(configured)) return NO_WALLETS;
  return (await walletSwitchOn(restaurantId)) ? configured : NO_WALLETS;
}

/** One of this restaurant's cards, as both wallets draw it. Null when it cannot be read. */
export async function loadWalletCard(
  restaurantId: string, cardId: string, locale: Locale, origin: string,
): Promise<WalletCard | null> {
  const db = createAdminClient();
  const [card, restaurant] = await Promise.all([
    db.from("loyalty_cards").select(`${CARD_COLUMNS}, code, credential_digest`).eq("restaurant_id", restaurantId).eq("id", cardId)
      .maybeSingle<CardRow & { code: string; credential_digest: string }>(),
    db.from("restaurants").select("name, logo, logo_url").eq("id", restaurantId).maybeSingle(),
  ]);
  if (card.error || restaurant.error || !card.data || !restaurant.data) return null;
  const program = await programOf(restaurantId);
  const state = await cardState(card.data, program?.reward ?? "");
  if (!state) return null;
  return {
    cardId,
    restaurantId,
    label: cardLabel(cardId),
    credentialDigest: card.data.credential_digest,
    face: cardFace(restaurant.data, { code: card.data.code, ...state }, origin),
    locale,
    origin,
  };
}

let images: { origin: string; value: PassImages } | null = null;

/** The app's icon, from the deployment's own public folder. */
export async function passImages(origin: string): Promise<PassImages> {
  if (images?.origin === origin) return images.value;
  const res = await fetch(`${origin}/icons/icon-180.png`, { signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`Pass icon unavailable (${res.status})`);
  const icon = Buffer.from(await res.arrayBuffer());
  images = { origin, value: { icon, logo: icon } };
  return images.value;
}
