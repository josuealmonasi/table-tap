/** Seconds between two verification links to one address: the screen and the route share it. */
export const RESEND_COOLDOWN_SECONDS = 60;

const KEY = "tt-signup-resend-at";

/** When the last link was asked for on this device, so a reload keeps counting. */
export function lastResendAt(): number {
  try { return Number(sessionStorage.getItem(KEY)) || 0; } catch { return 0; }
}

export function noteResend(at: number): void {
  try { sessionStorage.setItem(KEY, String(at)); } catch { /* private mode: the count just restarts */ }
}

/** Seconds left before another link may be asked for, never negative. */
export function secondsLeft(since: number, now: number): number {
  return Math.max(0, Math.ceil(RESEND_COOLDOWN_SECONDS - (now - since) / 1000));
}

/** 59 -> "0:59". */
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
