/**
 * Sharing the tips of closed shifts among the people who worked them.
 *
 * Pure. The database decides (`save_tip_split_v1`); this previews the same
 * figures while the manager is still choosing, and reads what they send.
 *
 * Units are hundredths of an hour or of a point, so 7.5 hours is 750 and no
 * fraction is ever multiplied by money. Amounts are whole cents.
 */

export const TIP_BASES = ["equal", "hours", "points"] as const;
export type TipBasis = (typeof TIP_BASES)[number];

/** People one split may name: the same ceiling the database enforces. */
export const MAX_TIP_PEOPLE = 60;
/** The longest name typed for somebody without a login. */
export const MAX_TIP_NAME = 80;
/** How the restaurant groups its shifts before sharing them (`restaurants.tip_period`). */
export const TIP_PERIODS = ["shift", "day", "week", "month"] as const;
export type TipPeriod = (typeof TIP_PERIODS)[number];
export const isTipPeriod = (value: unknown): value is TipPeriod => TIP_PERIODS.some(p => p === value);
/** Shifts one split may cover: the same ceiling the database enforces. */
export const MAX_TIP_SHIFTS = 400;
const MAX_UNITS = 100_000;

export interface TipPool {
  currency: string;
  cashCents: number;
  cardCents: number;
  /** The part taken between the previous shift and this one. */
  beforeCents: number;
  poolCents: number;
}

export interface TipShare {
  userId: string | null;
  name: string;
  units: number;
  amountCents: number;
}

export interface TipSplit {
  id: string;
  basis: TipBasis;
  poolCents: number;
  createdBy: string;
  createdAt: string;
  shares: TipShare[];
}

/** The closed shifts shared together, their tips, and how they were shared if they were. */
export interface TipGroup {
  /** Its first shift: a shift is only ever in one group. */
  id: string;
  shiftIds: string[];
  period: TipPeriod;
  /** Its day, week or month is still running: a shift closed later is shared apart. */
  current: boolean;
  openedAt: string;
  closedAt: string;
  pool: TipPool;
  split: TipSplit | null;
}

/** One person's part of one split, as they see it in their profile. */
export interface MyTip { id: string; period: TipPeriod; openedAt: string; closedAt: string; currency: string; amountCents: number }

/** Somebody on the team who can take part. Owners never can. */
export interface TipPerson {
  userId: string;
  name: string;
  role: string;
}

/**
 * Whole cents first, then one spare cent each by largest remainder, ties in
 * the order given. The parts always add up to the pool.
 */
export function splitTips(poolCents: number, units: number[]): number[] {
  const total = units.reduce((sum, u) => sum + u, 0);
  if (total <= 0) return units.map(() => 0);
  const cuts = units.map((u, i) => ({ i, cents: Math.floor((poolCents * u) / total), rest: (poolCents * u) % total }));
  const spare = poolCents - cuts.reduce((sum, c) => sum + c.cents, 0);
  const lucky = new Set([...cuts].sort((a, b) => b.rest - a.rest || a.i - b.i).slice(0, spare).map(c => c.i));
  return cuts.map(c => c.cents + (lucky.has(c.i) ? 1 : 0));
}

/** Hours or points as units, or null when nothing can be shared by them. */
export function unitsFrom(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const units = Math.round(value * 100);
  return units >= 1 && units <= MAX_UNITS ? units : null;
}

export interface TipShareInput { user_id?: string; name?: string; units: number }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The people a request names, or null when any of them cannot be read. */
export function tipSharesOf(raw: unknown): TipShareInput[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_TIP_PEOPLE) return null;
  const seen = new Set<string>();
  const shares: TipShareInput[] = [];
  for (const entry of raw as { userId?: unknown; name?: unknown; units?: unknown }[]) {
    if (!entry || typeof entry !== "object") return null;
    const units = entry.units;
    if (typeof units !== "number" || !Number.isInteger(units) || units < 1 || units > MAX_UNITS) return null;
    if (entry.userId !== undefined && entry.userId !== null) {
      if (typeof entry.userId !== "string" || !UUID.test(entry.userId)) return null;
      const id = entry.userId.toLowerCase();
      if (seen.has(id)) return null;
      seen.add(id);
      shares.push({ user_id: id, units });
      continue;
    }
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!name || name.length > MAX_TIP_NAME) return null;
    shares.push({ name, units });
  }
  return shares;
}

/** Tips that came or went after they were shared: the split no longer adds up to them. */
export function splitIsStale(group: TipGroup): boolean {
  return group.split !== null && group.split.poolCents !== group.pool.poolCents;
}

/** The dates a split covers: a shift by its hours, a day by its date, the rest from first to last day. */
export function tipDates(of: { period: TipPeriod; openedAt: string; closedAt: string }, dates: string, timeZone: string): string {
  const day = new Intl.DateTimeFormat(dates, { timeZone, weekday: "short", day: "numeric", month: "short" });
  const time = new Intl.DateTimeFormat(dates, { timeZone, hour: "2-digit", minute: "2-digit" });
  const from = new Date(of.openedAt), to = new Date(of.closedAt);
  if (of.period === "shift") return `${day.format(from)}, ${time.format(from)}–${time.format(to)}`;
  if (of.period === "day" || day.format(from) === day.format(to)) return day.format(from);
  return `${day.format(from)} – ${day.format(to)}`;
}
