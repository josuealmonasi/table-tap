"use client";

import { membershipDeadline, membershipRead } from "@/lib/membership-read";
import type { JoinState } from "@/lib/table-membership";
import type { PendingPhone } from "@/lib/table-member-requests";

export interface PhoneMembership extends JoinState {
  pass: string;
  /** Null is a failed secondary read; older replies may omit this field. */
  pending?: PendingPhone[] | null;
}

export async function readPhoneMembership(restaurantId: string, tableId: string, signal: AbortSignal): Promise<PhoneMembership> {
  const params = new URLSearchParams({ restaurantId, tableId, admission: "1" });
  const state = await membershipRead<PhoneMembership | { status: "join" }>(`/api/table-membership?${params}`, { signal });
  return state.status === "join" ? requestPhoneMembership(restaurantId, tableId, signal) : state;
}

let reading: Promise<void> = Promise.resolve();

/**
 * Two first loads must not each replace the HttpOnly cookie: the later reply
 * could erase the credential whose order just reached the kitchen. Serialize
 * within this page, and across tabs where the browser provides Web Locks.
 */
export function requestPhoneMembership(restaurantId: string, tableId: string, signal?: AbortSignal, code?: string): Promise<PhoneMembership> {
  async function read(signal: AbortSignal): Promise<PhoneMembership> {
    try {
      const res = await fetch("/api/table-membership", {
        signal,
        method: "POST", headers: { "Content-Type": "application/json", ...(code ? { "X-Table-Admission": "code" } : {}) },
        body: JSON.stringify({ restaurantId, tableId, code }),
      });
      if (res.status === 429) {
        const refusal = await res.json() as Partial<JoinState>;
        // A full list did not queue this phone. Keep polling without claiming
        // it is waiting for a decision that nobody can make.
        if (refusal.status === "full" && typeof refusal.sessionId === "string" && refusal.diner === null) {
          return { status: "full", sessionId: refusal.sessionId, diner: null, pass: "", pending: [] };
        }
      }
      if (!res.ok) throw new Error("Admission request refused");
      return await res.json() as PhoneMembership;
    } catch (cause) {
      // The hook reports this through the dictionaries; a refused read never
      // stands in for an empty table or a decision the phone did not receive.
      throw new Error("Could not check admission", { cause });
    }
  }
  const run = (): Promise<PhoneMembership> => membershipDeadline(async attemptSignal =>
    typeof navigator !== "undefined" && navigator.locks
      ? await navigator.locks.request("tt-table-member", { signal: attemptSignal }, () => read(attemptSignal))
      : await read(attemptSignal), signal);
  const next = reading.then(run, run);
  reading = next.then(() => {}, () => {});
  return next;
}
