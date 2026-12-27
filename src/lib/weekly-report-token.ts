import { createHmac, timingSafeEqual } from "node:crypto";
import { isLocale, type Locale } from "@/lib/i18n";

interface WeeklyStop { restaurantId: string; userId: string; locale: Locale }

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function sign(body: string): string {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) throw new Error("Weekly report link signing is unavailable");
  return createHmac("sha256", secret).update(`weekly-report-stop-v1|${body}`).digest("base64url");
}

/** The link in every weekly report. It only ever turns that person's report off, so it does not expire. */
export function weeklyStopToken({ restaurantId, userId, locale }: WeeklyStop): string {
  const body = [restaurantId, userId, locale].join(".");
  return `${body}.${sign(body)}`;
}

export function readWeeklyStopToken(raw: string | null): WeeklyStop | null {
  if (!raw || raw.length > 160) return null;
  const [restaurantId, userId, locale, sig, ...rest] = raw.split(".");
  if (rest.length || !UUID.test(restaurantId) || !UUID.test(userId ?? "") || !isLocale(locale)
    || !/^[A-Za-z0-9_-]{43}$/.test(sig ?? "")) return null;
  const expected = sign([restaurantId, userId, locale].join("."));
  return timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? { restaurantId, userId, locale } : null;
}
