import { createHmac, timingSafeEqual } from "node:crypto";

interface SessionClaims {
  sub?: unknown;
  session_id?: unknown;
}

export function passwordResetBinding(claims: SessionClaims | undefined): string | null {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret || typeof claims?.sub !== "string" || typeof claims.session_id !== "string") return null;
  return createHmac("sha256", secret).update(JSON.stringify(["password-reset", claims.sub, claims.session_id])).digest("hex");
}

export function matchesPasswordResetBinding(binding: unknown, claims: SessionClaims | undefined): boolean {
  if (typeof binding !== "string" || !/^[a-f0-9]{64}$/.test(binding)) return false;
  const expected = passwordResetBinding(claims);
  return expected !== null && timingSafeEqual(Buffer.from(binding, "hex"), Buffer.from(expected, "hex"));
}
