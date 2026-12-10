// ============================================================================
// Writing loyalty classes and objects to the Google Wallet API.
//
// SERVER-ONLY. The service account signs a JWT for an OAuth access token
// (scope `wallet_object.issuer`), kept until a minute before it expires. Each
// write is "update, else insert": a PUT of the whole resource, and a POST when
// Google answers 404. Errors carry the status only — Google's answer can echo
// the object, and the object holds the card's code.
// ============================================================================
import { importPKCS8, SignJWT } from "jose";
import type { GoogleWalletConfig } from "./config";
import { googleLoyaltyClass, googleLoyaltyObject, googleRetiredObject } from "./google-pass";
import type { WalletCard } from "./pass-text";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://walletobjects.googleapis.com/walletobjects/v1";
const SCOPE = "https://www.googleapis.com/auth/wallet_object.issuer";
const TIMEOUT_MS = 8_000;

let cached: { email: string; token: string; expires: number } | null = null;

async function accessToken(config: GoogleWalletConfig): Promise<string> {
  const email = config.account.client_email;
  if (cached && cached.email === email && cached.expires > Date.now() + 60_000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: SCOPE })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(email)
    .setAudience(TOKEN_URL)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(await importPKCS8(config.account.private_key, "RS256"));
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (!res.ok || !data.access_token) throw new Error(`Google token refused (${res.status})`);
  cached = { email, token: data.access_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return data.access_token;
}

async function call(config: GoogleWalletConfig, method: string, path: string, body: object): Promise<number> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await accessToken(config)}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await res.arrayBuffer().catch(() => null);
  return res.status;
}

async function upsert(config: GoogleWalletConfig, kind: "loyaltyClass" | "loyaltyObject", resource: Record<string, unknown>) {
  const id = encodeURIComponent(String(resource.id));
  let status = await call(config, "PUT", `/${kind}/${id}`, resource);
  if (status === 404) status = await call(config, "POST", `/${kind}`, resource);
  if (status < 200 || status >= 300) throw new Error(`Google Wallet ${kind} write refused (${status})`);
}

/** The restaurant's class and the card's object for this code generation. */
export async function writeGoogleCard(config: GoogleWalletConfig, card: WalletCard, generation: number): Promise<void> {
  await upsert(config, "loyaltyClass", googleLoyaltyClass(card, config.issuerId));
  await upsert(config, "loyaltyObject", googleLoyaltyObject(card, config.issuerId, generation));
}

/** After a stamp or a redemption: the current generation's object only. */
export async function updateGoogleCard(config: GoogleWalletConfig, card: WalletCard, generation: number): Promise<void> {
  await upsert(config, "loyaltyObject", googleLoyaltyObject(card, config.issuerId, generation));
}

/**
 * After a new code: the old generation's object replaced whole (PUT) by an
 * inactive one with no barcode. Never inserted — one Google never had is done.
 */
export async function retireGoogleObject(
  config: GoogleWalletConfig, restaurantId: string, cardId: string, generation: number, label: string,
): Promise<void> {
  const resource = googleRetiredObject(config.issuerId, restaurantId, cardId, generation, label);
  const status = await call(config, "PUT", `/loyaltyObject/${encodeURIComponent(String(resource.id))}`, resource);
  if (status !== 404 && (status < 200 || status >= 300)) throw new Error(`Google Wallet retire refused (${status})`);
}
