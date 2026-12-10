import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const OWNER_PREFIX = "tt-loyalty-owner-";
const EMAIL_PREFIX = "tt-loyalty-email-owner-";
const ownerCookieKey = (code: string) => createHash("sha256").update(`loyalty-owner-cookie|${code}`).digest("hex");
const cardCookieKey = (id: string) => createHash("sha256").update(`loyalty-owner-card|${id}`).digest("hex");

export function newOwnerSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashOwnerSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function readOwnerSecret(req: NextRequest, code: string, cardId?: string): string | null {
  const prefix = req.nextUrl.pathname === "/api/loyalty/card-email" ? EMAIL_PREFIX : OWNER_PREFIX;
  const secret = (cardId ? req.cookies.get(prefix + cardCookieKey(cardId))?.value : undefined)
    ?? req.cookies.get(prefix + ownerCookieKey(code))?.value ?? req.cookies.get(prefix + code)?.value;
  return secret && TOKEN.test(secret) ? secret : null;
}

export function matchesOwnerSecret(secret: string | null, hash: string | null): boolean {
  return Boolean(secret && hash && SHA256.test(hash)
    && timingSafeEqual(Buffer.from(hashOwnerSecret(secret), "hex"), Buffer.from(hash, "hex")));
}

export function keepOwnerSecret(response: NextResponse, code: string, secret: string | null, req?: NextRequest, cardId?: string): NextResponse {
  setSecretCookie(response, OWNER_PREFIX + (cardId ? cardCookieKey(cardId) : ownerCookieKey(code)), "/api/rewards", secret);
  if (cardId && req?.cookies.has(OWNER_PREFIX + ownerCookieKey(code))) {
    setSecretCookie(response, OWNER_PREFIX + ownerCookieKey(code), "/api/rewards", null);
    setSecretCookie(response, EMAIL_PREFIX + ownerCookieKey(code), "/api/loyalty/card-email", null);
  }
  // The rewards path cannot see the old email cookie. Clear that counterpart
  // when the old rewards cookie confirms this browser used the legacy names.
  if (req?.cookies.has(OWNER_PREFIX + code)) {
    setSecretCookie(response, OWNER_PREFIX + code, "/api/rewards", null);
    setSecretCookie(response, EMAIL_PREFIX + code, "/api/loyalty/card-email", null);
  }
  return keepEmailOwnerSecret(response, code, secret, cardId);
}

export function keepEmailOwnerSecret(response: NextResponse, code: string, secret: string | null, cardId?: string): NextResponse {
  return setSecretCookie(response, EMAIL_PREFIX + (cardId ? cardCookieKey(cardId) : ownerCookieKey(code)), "/api/loyalty/card-email", secret);
}

export function refreshOwnerEmailAccess(req: NextRequest, response: NextResponse, code: string, secret: string, cardId?: string): NextResponse {
  return req.cookies.has(OWNER_PREFIX + code) || req.cookies.has(OWNER_PREFIX + ownerCookieKey(code))
    ? keepOwnerSecret(response, code, secret, req, cardId)
    : keepEmailOwnerSecret(response, code, secret, cardId);
}

function setSecretCookie(response: NextResponse, name: string, path: string, secret: string | null): NextResponse {
  response.cookies.set(name, secret ?? "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path,
    maxAge: secret ? 365 * 24 * 60 * 60 : 0,
  });
  return response;
}
