/**
 * Status moves made while the connection was gone.
 *
 * The kitchen board already moved an order optimistically and then fired the
 * PATCH without catching anything, so a tap made on a dropped connection showed
 * as applied and never reached the server. The ticket looked done to the person
 * who moved it and untouched to everyone else.
 *
 * Only status moves queue. A payment, a settlement or an approval never does:
 * replaying money is how the same table pays twice, so those refuse while
 * offline and say why.
 *
 * Each entry remembers the status it moved FROM. Work done on a dead connection
 * is older than work done on a live one, so the server applies a queued move
 * only if nothing has happened to the order since — a waiter's queued
 * "preparing" must not drag back an order the kitchen has already called ready.
 */
import type { OrderStatus } from "@/lib/types";
import { LIVE_FLOW } from "@/lib/order-flow";

const KEY = "tt-offline-queue";

export interface QueuedMove {
  id: string;
  /** What it was when the person moved it — the server checks this. */
  from: OrderStatus;
  to: OrderStatus;
  /** Older entries without a revision may only apply to cycle zero. */
  revision?: number;
  /** When they moved it, for showing how long the board has been waiting. */
  at: number;
  /**
   * The user who made it. A shared tablet's next login sent the last person's
   * stored moves with its own cookies, moves it never chose and the first
   * person may not have been allowed (sweep 3, finding 3). Old entries have none.
   */
  by?: string;
}

/** One move's identity in the queue: a flush removes exactly what it sent. */
export const moveKey = (m: QueuedMove): string => `${m.id}:${m.from}:${m.to}:${m.revision ?? 0}:${m.at}`;

/**
 * What is left once a flush has answered: everything stored now, minus the
 * moves it handled and did not keep. Writing back the flush's own snapshot
 * erased any move another tap or tab queued while it waited (sweep 3, finding 4).
 */
export function afterFlush(stored: QueuedMove[], handled: QueuedMove[], kept: QueuedMove[]): QueuedMove[] {
  const done = new Set(handled.map(moveKey));
  const keep = new Set(kept.map(moveKey));
  return stored.filter(m => !done.has(moveKey(m)) || keep.has(moveKey(m)));
}

/**
 * Adds a move, one stage at a time.
 *
 * Three taps on one ticket while the wifi is out used to fold into one jump:
 * where it started and where it ended. The server now accepts only the next
 * stage or a step back — a jump is how a stale board reopened a ticket — so
 * every step is kept and sent in order. A tap that ends where it began is
 * nothing to send.
 */
export function enqueue(queue: QueuedMove[], move: QueuedMove): QueuedMove[] {
  return move.from === move.to ? queue : [...queue, ...forwardSteps(move)];
}

/** Old clients saved one jump for several taps. Replay its permitted steps. */
function forwardSteps(move: QueuedMove): QueuedMove[] {
  const flow: OrderStatus[] = [...LIVE_FLOW, "completed"];
  const from = flow.indexOf(move.from);
  const to = flow.indexOf(move.to);
  if (from < 0 || to <= from + 1) return [move];
  return flow.slice(from, to).map((stage, i) => ({ ...move, from: stage, to: flow[from + i + 1] }));
}

/** Reads the queue, tolerating a browser that will not give us storage. */
export function readQueue(): QueuedMove[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is QueuedMove =>
        typeof m === "object" && m !== null && typeof (m as QueuedMove).id === "string",
    ).flatMap(forwardSteps);
  } catch {
    return [];
  }
}

/** Writes it back, and never throws: a full disk must not break the board. */
export function writeQueue(queue: QueuedMove[]): void {
  try {
    if (queue.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(queue));
  } catch {
    // A private window with storage denied still gets a working board; it just
    // cannot hold work across a reload, which is better than not loading.
  }
}
