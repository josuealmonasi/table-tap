"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/lib/i18n/context";
import { membershipRead } from "@/lib/membership-read";
import { pollAfterSettle } from "@/lib/poll-after-settle";
import { isWaitlistPhoneSeconds, WAITLIST_PHONE_DEFAULT, WAITLIST_POLL_MS, type WaitlistPlace } from "@/lib/waitlist";

interface Answer { open: boolean; place: WaitlistPlace | null; everySeconds?: number }

/** This phone's place in line, kept current while the page is on screen. */
export function useWaitlistPlace(restaurantId: string) {
  const t = useT();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [unread, setUnread] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    let missed = false;
    let seconds = WAITLIST_PHONE_DEFAULT;
    const poll = pollAfterSettle(async signal => {
      try {
        const next = await membershipRead<Answer>(`/api/waitlist?restaurantId=${restaurantId}`, { signal });
        missed = false;
        if (isWaitlistPhoneSeconds(next.everySeconds)) seconds = next.everySeconds;
        if (active) { setAnswer(next); setUnread(false); }
      } catch { missed = true; if (active) setUnread(true); /* The last place read stays on screen. */ }
    // The restaurant sets the pace; an answer that never came is asked for again sooner.
    }, WAITLIST_POLL_MS, { pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true },
    () => missed ? WAITLIST_POLL_MS : seconds * 1000);
    return () => { active = false; poll.stop(); };
  }, [restaurantId, revision]);

  const send = useCallback(async (method: "POST" | "DELETE", body: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/waitlist", {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ restaurantId, ...body }),
      });
      const data = await res.json() as Partial<Answer> & { error?: string };
      if (!res.ok) { setError(data.error ?? t("waitlist.failed")); return false; }
      if (method === "DELETE") setAnswer(was => ({ open: was?.open ?? true, place: null }));
      else if (data.place) setAnswer({ open: true, place: data.place });
      setRevision(n => n + 1);
      return true;
    } catch {
      setError(t("waitlist.failed"));
      return false;
    } finally { setBusy(false); }
  }, [restaurantId, t]);

  const join = useCallback((name: string, party: number, key: string | null) => send("POST", { name, party, key }), [send]);
  const leave = useCallback(() => send("DELETE", {}), [send]);
  return { answer, unread, busy, error, join, leave };
}
