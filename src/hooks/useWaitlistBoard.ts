"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import { membershipRead } from "@/lib/membership-read";
import { pollAfterSettle } from "@/lib/poll-after-settle";
import { WAITLIST_POLL_MS, type WaitlistBoard, type WaitlistQr } from "@/lib/waitlist";

export interface WaitlistState { open: boolean; qr: WaitlistQr | null; board: WaitlistBoard | null }

/** The list and its QR, kept current, and the floor's actions on it. */
export function useWaitlistBoard(initial: WaitlistState) {
  const t = useT();
  const toast = useToast();
  const [state, setState] = useState(initial);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    const poll = pollAfterSettle(async signal => {
      try {
        const next = await membershipRead<WaitlistState>("/api/waitlist/board", { signal });
        if (active) { setState(next); setStale(false); }
      } catch { if (active) setStale(true); }
    }, WAITLIST_POLL_MS, { pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true });
    return () => { active = false; poll.stop(); };
  }, [revision]);

  /** Whether it was saved. A refusal means somebody moved first, so the list is read again either way. */
  const act = useCallback(async (method: "POST" | "PATCH" | "DELETE", body: Record<string, unknown>, done: string): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await fetch("/api/waitlist/board", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.ok) { toast(done); return true; }
      const data = await res.json().catch(() => ({})) as { error?: string };
      toast(data.error ?? t("waitlist.failed"), "error");
      return false;
    } catch {
      toast(t("waitlist.failed"), "error");
      return false;
    } finally { setBusy(false); setRevision(n => n + 1); }
  }, [t, toast]);

  return { ...state, stale, busy, act };
}
