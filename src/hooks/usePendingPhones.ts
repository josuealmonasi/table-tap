"use client";

import { useCallback, useEffect, useState } from "react";
import type { PendingPhone } from "@/lib/table-member-requests";
import { membershipRead } from "@/lib/membership-read";
import { MEMBER_POLL_MS } from "@/lib/poll";
import { pollAfterSettle } from "@/lib/poll-after-settle";

const EMPTY_QUEUE_MS = 15_000;

/** Admission stays current without reloading the board. */
export function usePendingPhones(restaurantId: string, enabled: boolean) {
  const [pending, setPending] = useState<PendingPhone[]>([]);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let delay = MEMBER_POLL_MS;
    async function read(signal: AbortSignal) {
      try {
        const data = await membershipRead<{ pending?: PendingPhone[] }>(
          `/api/table-membership?restaurantId=${restaurantId}`, { signal },
        );
        if (!active) return;
        const next = data.pending ?? [];
        delay = next.length ? MEMBER_POLL_MS : EMPTY_QUEUE_MS;
        setPending(next);
      } catch { /* A lost poll keeps the requests that were already visible. */ }
    }
    const poll = pollAfterSettle(read, MEMBER_POLL_MS, {
      pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true,
    }, () => delay);
    return () => { active = false; poll.stop(); };
  }, [restaurantId, enabled, revision]);
  return { pending: enabled ? pending : [], refresh };
}
