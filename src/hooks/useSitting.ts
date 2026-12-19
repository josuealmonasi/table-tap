"use client";

import { pollAfterSettle } from "@/lib/poll-after-settle";
import { useEffect, useState } from "react";
import { forgetSitting, recallSitting } from "@/lib/table-binding";

export interface OpenElsewhere {
  tableLabel: string;
  owed: number;
  /** Where that bill is, so the diner can go and settle it. */
  tableId: string;
}

/** How often a blocked phone asks again whether the other bill was paid. */
export const ELSEWHERE_RECHECK_MS = 15_000;

/**
 * Whether this phone already owes for a different table.
 *
 * Asked once when a menu loads. The answer comes from the server, because the
 * phone only remembers an id — whether that sitting is still open, and whether
 * anything is still owed on it, is not the phone's to decide.
 *
 * A sitting that has been paid, written off, or has simply aged out comes back
 * closed, and the note it left on this device is thrown away. That is the
 * "resets itself" half: nobody has to remember to unbind anybody.
 */
export function useSitting(
  restaurantId: string,
  tableId: string | null,
): OpenElsewhere | null {
  const [elsewhere, setElsewhere] = useState<OpenElsewhere | null>(null);

  useEffect(() => {
    if (!tableId) return; // a counter order binds nobody
    const sitting = recallSitting(restaurantId);
    if (!sitting || sitting.tableId === tableId) return;

    let active = true;
    // A refusal is not an answer. It used to stand in as `{ open: false }`,
    // and "closed" is what makes this phone forget the table: one 429 threw
    // away the note of a bill it still owed.
    const check = (signal?: AbortSignal) => fetch(`/api/session?id=${sitting.sessionId}`, { signal })
      .then(async r => {
        if (!r.ok || !active || signal?.aborted) return;
        const d = (await r.json()) as { open: boolean; tableLabel?: string; owed?: number };
        if (!active || signal?.aborted) return;
        if (!d.open) {
          forgetSitting(restaurantId); // settled or aged out: they are free
          setElsewhere(null);
          poll.stop();
          return;
        }
        setElsewhere({ tableLabel: d.tableLabel ?? "", owed: d.owed ?? 0, tableId: sitting.tableId });
      })
      .catch(() => {
        // A check we could not make must not stop somebody ordering dinner.
      });
    // Asked again while blocked: checked once, the notice stayed after
    // somebody else paid the other table (A5, end-to-end review). The first
    // check is part of the poll too, so one that never answers times out and
    // is asked again rather than leaving nothing to recheck (audit of #648).
    const poll = pollAfterSettle(check, ELSEWHERE_RECHECK_MS, {
      pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true,
    });

    return () => {
      active = false;
      poll.stop();
    };
  }, [restaurantId, tableId]);

  return elsewhere;
}
