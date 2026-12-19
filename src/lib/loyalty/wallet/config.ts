// ============================================================================
// Whether each wallet can run, read from the server's environment only.
//
// SERVER-ONLY. Apple Wallet and Google Wallet stay invisible — no button, no
// route behaviour, no copy — until every variable that wallet needs is set.
// A half-configured wallet is an unconfigured one: a pass signed without its
// intermediate, or a save link with no issuer, is a button that fails on the
// diner's phone. Nothing here touches the network or the database, so asking
// is free and an unconfigured deployment never reaches either.
// ============================================================================

export interface AppleWalletConfig {
  teamId: string;
  passTypeId: string;
  /** The Pass Type ID certificate and key, as a PKCS#12 file. */
  p12: Buffer;
  p12Password: string;
  /** Apple's WWDR intermediate certificate, PEM. */
  wwdrPem: string;
  /** Keys the per-pass authentication tokens. */
  tokenSecret: string;
}

export interface GoogleServiceAccount {
  client_email: string;
  private_key: string;
}

export interface GoogleWalletConfig {
  issuerId: string;
  account: GoogleServiceAccount;
}

const env = (name: string): string => (process.env[name] ?? "").trim();

/** A PEM pasted as-is or base64-encoded (Vercel keeps one-line values best). */
export function pemFrom(value: string): string {
  if (value.includes("-----BEGIN")) return value.replace(/\\n/g, "\n");
  const decoded = Buffer.from(value, "base64").toString("utf8");
  return decoded.includes("-----BEGIN") ? decoded : "";
}

/** A JSON key pasted as-is or base64-encoded. */
function accountFrom(value: string): GoogleServiceAccount | null {
  const text = value.startsWith("{") ? value : Buffer.from(value, "base64").toString("utf8");
  try {
    const parsed = JSON.parse(text) as Partial<GoogleServiceAccount>;
    if (typeof parsed.client_email !== "string" || typeof parsed.private_key !== "string") return null;
    if (!parsed.private_key.includes("PRIVATE KEY")) return null;
    return { client_email: parsed.client_email, private_key: parsed.private_key };
  } catch {
    return null;
  }
}

/** Apple Wallet, or null while any of its six variables is missing or unreadable. */
export function appleWalletConfig(): AppleWalletConfig | null {
  const teamId = env("APPLE_TEAM_ID");
  const passTypeId = env("APPLE_PASS_TYPE_ID");
  const p12 = env("APPLE_PASS_P12");
  const p12Password = process.env.APPLE_PASS_P12_PASSWORD ?? "";
  const wwdrPem = pemFrom(env("APPLE_WWDR_PEM"));
  const tokenSecret = env("WALLET_TOKEN_SECRET");
  if (!teamId || !/^pass\.[A-Za-z0-9.-]+$/.test(passTypeId) || !p12 || !p12Password || !wwdrPem) return null;
  if (tokenSecret.length < 32) return null;
  return { teamId, passTypeId, p12: Buffer.from(p12, "base64"), p12Password, wwdrPem, tokenSecret };
}

/** Google Wallet, or null while its issuer or service account is missing. */
export function googleWalletConfig(): GoogleWalletConfig | null {
  const issuerId = env("GOOGLE_WALLET_ISSUER_ID");
  const raw = env("GOOGLE_WALLET_SA_JSON");
  if (!/^\d{6,25}$/.test(issuerId) || !raw) return null;
  const account = accountFrom(raw);
  return account ? { issuerId, account } : null;
}

export interface WalletKinds {
  apple: boolean;
  google: boolean;
}

/** Which wallets this deployment could offer at all. */
export function configuredWallets(): WalletKinds {
  return { apple: appleWalletConfig() !== null, google: googleWalletConfig() !== null };
}

export const anyWallet = (kinds: WalletKinds): boolean => kinds.apple || kinds.google;

/**
 * Where the pass points: its barcode link, Apple's update service and the
 * Google links. The site's own address when set, else the host this request
 * reached (never its `Origin` header), else production.
 */
export function walletOrigin(requestOrigin?: string): string {
  const fixed = env("NEXT_PUBLIC_SITE_URL");
  return (fixed || requestOrigin || "https://tabletap.shop").replace(/\/+$/, "");
}
