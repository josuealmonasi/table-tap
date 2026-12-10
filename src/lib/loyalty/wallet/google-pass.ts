// ============================================================================
// The visit card as a Google Wallet loyalty object, and its "save" link.
//
// SERVER-ONLY. One loyalty class per restaurant (its name and mark), one
// object per card. The object is written to Google with the service account
// BEFORE the save link is made (`google-api.ts`), so the link's JWT names the
// object by id only: the card's code — which rides in the barcode — never
// appears in a URL, a browser's history or a referrer. Google holds the data,
// so an update rewrites the object; there is no device registry.
//
// The object id carries the card's code GENERATION (`wallet_passes.generation`),
// never the code: a reissued code gets a new object, and the old one is
// retired (INACTIVE, no barcode) instead of being handed the new code. The
// save link expires after five minutes, since it lands in browser history.
// ============================================================================
import { importPKCS8, SignJWT } from "jose";
import type { GoogleWalletConfig } from "./config";
import { passText, type WalletCard } from "./pass-text";

export const GOOGLE_SAVE_URL = "https://pay.google.com/gp/v/save/";

export const googleClassId = (issuerId: string, restaurantId: string): string => `${issuerId}.tabletap-r-${restaurantId}`;
export const googleObjectId = (issuerId: string, cardId: string, generation: number): string =>
  `${issuerId}.tabletap-c-${cardId}-g${generation}`;
export const SAVE_LINK_SECONDS = 5 * 60;

/** An https mark the restaurant uploaded, else the app's own icon. */
function logoUri(card: WalletCard): string {
  const uploaded = card.face.logoUrl;
  return uploaded && uploaded.startsWith("https://") ? uploaded : `${card.origin}/icons/icon-512.png`;
}

export function googleLoyaltyClass(card: WalletCard, issuerId: string): Record<string, unknown> {
  return {
    id: googleClassId(issuerId, card.restaurantId),
    issuerName: card.face.restaurantName,
    programName: passText(card).description,
    programLogo: { sourceUri: { uri: logoUri(card) } },
    hexBackgroundColor: "#0e6e6e",
    countryCode: "MX",
    reviewStatus: "UNDER_REVIEW",
    multipleDevicesAndHoldersAllowedStatus: "ONE_USER_ALL_DEVICES",
  };
}

export function googleLoyaltyObject(card: WalletCard, issuerId: string, generation: number): Record<string, unknown> {
  const text = passText(card);
  return {
    id: googleObjectId(issuerId, card.cardId, generation),
    classId: googleClassId(issuerId, card.restaurantId),
    state: "ACTIVE",
    accountId: card.label,
    accountName: card.label,
    loyaltyPoints: { label: text.visitsLabel, balance: { string: text.visitsValue } },
    secondaryLoyaltyPoints: { label: text.nextLabel, balance: { string: text.nextValue } },
    // alternateText replaces the default caption, which would be the value: the code.
    barcode: { type: "QR_CODE", value: card.face.qrPayload, alternateText: card.label },
    textModulesData: [
      { id: "how", header: text.howLabel, body: text.howValue },
      { id: "privacy", header: text.privacyLabel, body: text.privacyValue },
    ],
    linksModuleData: { uris: [{ id: "rewards", uri: `${card.origin}/rewards`, description: text.checkAt }] },
  };
}

/** A generation whose code was replaced: inactive, and with no barcode at all. */
export function googleRetiredObject(
  issuerId: string, restaurantId: string, cardId: string, generation: number, label: string,
): Record<string, unknown> {
  return {
    id: googleObjectId(issuerId, cardId, generation),
    classId: googleClassId(issuerId, restaurantId),
    state: "INACTIVE",
    accountId: label,
    accountName: label,
  };
}

/** The "Add to Google Wallet" link for an object already written to Google. */
export async function googleSaveUrl(config: GoogleWalletConfig, objectId: string, origin: string, now = Date.now()): Promise<string> {
  const key = await importPKCS8(config.account.private_key, "RS256");
  const jwt = await new SignJWT({
    origins: [origin],
    typ: "savetowallet",
    payload: { loyaltyObjects: [{ id: objectId }] },
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(config.account.client_email)
    .setAudience("google")
    .setIssuedAt(Math.floor(now / 1000))
    .setExpirationTime(Math.floor(now / 1000) + SAVE_LINK_SECONDS)
    .sign(key);
  return `${GOOGLE_SAVE_URL}${jwt}`;
}
