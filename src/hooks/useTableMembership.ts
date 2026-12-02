"use client";

import { pollAfterSettle } from "@/lib/poll-after-settle";
import { useCallback, useEffect, useRef, useState } from "react";
import { readPhoneMembership, requestPhoneMembership, type PhoneMembership } from "@/lib/table-member-client";
export type { PhoneMembership } from "@/lib/table-member-client";
import type { PendingPhone } from "@/lib/table-member-requests";
import { MEMBER_POLL_MS } from "@/lib/poll";
import { rememberSitting } from "@/lib/table-binding";

interface MembershipRead {
  scope: string;
  state: PhoneMembership | null;
  pending: PendingPhone[];
  error: boolean;
  pendingError: boolean;
}
const emptyRead = (scope: string): MembershipRead => ({ scope, state: null, pending: [], error: false, pendingError: false });
const IDLE_ADMISSION_MS = 30_000;
const MAX_WAITING_MS = 20_000;

/** Anonymous phones poll: opening membership rows to realtime would expose credentials. */
export function useTableMembership(restaurantId: string, tableId: string | null) {
  const scope = `${restaurantId}:${tableId ?? ""}`;
  const [result, setResult] = useState(() => emptyRead(scope));
  const refreshRead = useRef<(() => Promise<void>) | null>(null);
  const refresh = useCallback(() => { void refreshRead.current?.(); }, []);

  useEffect(() => {
    const targetTable = tableId;
    if (!targetTable) return;
    let active = true;
    let running = false;
    let last: PhoneMembership | null = null;
    let waiting = MEMBER_POLL_MS;
    const read = async (signal: AbortSignal) => {
      if (running) return;
      running = true;
      try {
        const next = !last || last.status === "pending"
          ? await requestPhoneMembership(restaurantId, targetTable, signal)
          : await readPhoneMembership(restaurantId, targetTable, signal);
        if (!active) return;
        waiting = next.status === "pending" && last?.status === "pending" && next.sessionId === last.sessionId
          ? Math.min(waiting * 2, MAX_WAITING_MS) : MEMBER_POLL_MS;
        last = next;
        const approved = next.status === "approved" && next.sessionId !== null;
        if (approved && next.sessionId) rememberSitting(restaurantId, next.sessionId, targetTable);
        setResult(previous => ({
          scope, state: next, error: false, pendingError: approved && next.pending == null,
          pending: approved ? next.pending ?? (
            previous.scope === scope && previous.state?.sessionId === next.sessionId ? previous.pending : []
          ) : [],
        }));
      } catch {
        waiting = Math.min(waiting * 2, MAX_WAITING_MS);
        if (active) setResult(previous => ({ ...(previous.scope === scope ? previous : emptyRead(scope)), error: true }));
      } finally { running = false; }
    };
    const poll = pollAfterSettle(read, MEMBER_POLL_MS, { pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true },
      () => !last || last.status === "pending" ? waiting : IDLE_ADMISSION_MS);
    refreshRead.current = () => running ? poll.refresh().then(poll.refresh) : poll.refresh();
    return () => {
      active = false;
      poll.stop();
      refreshRead.current = null;
    };
  }, [restaurantId, tableId, scope]);

  // A changed table cannot render the old sitting while its first poll waits.
  const current = result.scope === scope ? result : emptyRead(scope);
  return { state: current.state, pending: current.pending, error: current.error, pendingError: current.pendingError, refresh };
}
