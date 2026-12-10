// ============================================================================
// The authentication token Apple sends back with every update request.
//
// Derived, not random: the same card always gets the same token, so a diner
// who adds the pass again (another device, a deleted pass) does not lock the
// first copy out. The database keeps only its SHA-256 (`wallet_passes`), so a
// leaked table row cannot impersonate a phone; rotating WALLET_TOKEN_SECRET
// retires every token at once.
// ============================================================================
import { createHash, createHmac } from "node:crypto";

export function applePassToken(secret: string, cardId: string): string {
  return createHmac("sha256", secret).update(`apple-pass|${cardId}`).digest("base64url");
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The token in `Authorization: ApplePass <token>`, or null. */
export function tokenFromHeader(header: string | null): string | null {
  const match = /^ApplePass ([A-Za-z0-9_-]{16,128})$/.exec(header ?? "");
  return match ? match[1] : null;
}
