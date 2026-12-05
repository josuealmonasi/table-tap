import { localDayKey, localHour, subtractLocalDays } from "@/lib/day-window";
import type { StockEmailSettings } from "./settings";

export const STOCK_EMAIL_AGE_BASIS = "restaurant local send hour";
const RETRY_CUTOFF_HOUR = 3;

export function previousStockEmailDay(now: Date, timezone: string): string {
  return localDayKey(subtractLocalDays(now, 1, timezone), timezone);
}

export function inStockEmailRetryWindow(now: Date, timezone: string): boolean {
  return localHour(now, timezone) < RETRY_CUTOFF_HOUR;
}

export function dueStockEmailDay(settings: Required<StockEmailSettings>, now: Date, timezone: string): string | null {
  if (!settings.enabled || localHour(now, timezone) < settings.hour) return null;
  const day = localDayKey(now, timezone);
  return settings.days.includes(new Date(`${day}T00:00:00Z`).getUTCDay()) ? day : null;
}
