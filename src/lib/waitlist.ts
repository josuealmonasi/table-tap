/** The waitlist's rules that both the browser and the server need. */

export const WAITLIST_NAME_MAX = 60;
export const WAITLIST_PARTY_MAX = 99;
/** How often the staff list asks again, and the pace the phones' request limit is sized for. */
export const WAITLIST_POLL_MS = 10_000;
/** How often a waiting phone may ask for its place, in seconds: the restaurant picks one in Settings. */
export const WAITLIST_PHONE_SECONDS = [30, 60, 90, 120, 150, 180, 210, 240, 270, 300] as const;
export const WAITLIST_PHONE_DEFAULT = 60;
export const isWaitlistPhoneSeconds = (value: unknown): value is number =>
  (WAITLIST_PHONE_SECONDS as readonly unknown[]).includes(value);
/** 32 hex characters: the shape of both the printed key and a rotating one. */
export const WAITLIST_KEY = /^[0-9a-f]{32}$/;

export const WAITLIST_QR_MODES = ["rotating", "printed"] as const;
export type WaitlistQrMode = (typeof WAITLIST_QR_MODES)[number];
export const isWaitlistQrMode = (value: unknown): value is WaitlistQrMode =>
  WAITLIST_QR_MODES.includes(value as WaitlistQrMode);

/** What Settings shows. No row reads as off, with the code that changes. */
export interface WaitlistSettingsView {
  enabled: boolean;
  qrMode: WaitlistQrMode;
  /** Seconds between one look and the next of a waiting phone. */
  phoneSeconds: number;
}

/** A QR that puts a phone on the list. `expiresAt` only for the code that changes. */
export interface WaitlistQr {
  url: string;
  svg: string;
  mode: WaitlistQrMode;
  expiresAt: string | null;
}

/** What a waiting phone knows about itself, and nothing about anybody else. */
export interface WaitlistPlace {
  status: "waiting" | "called" | "seated" | "no_show" | "removed";
  name: string;
  party: number;
  /** Groups still waiting that came first. */
  ahead: number;
  tableLabel: string | null;
  /** The table's menu, once seated. */
  tableUrl: string | null;
}

export interface WaitlistEntry {
  id: string;
  name: string;
  party: number;
  status: "waiting" | "called";
  created_at: string;
  called_at: string | null;
  table_id: string | null;
  /** False for a group staff wrote down: nobody's phone will tell them. */
  phone: boolean;
}

export interface WaitlistTable {
  id: string;
  label: string;
  seats: number | null;
  busy: boolean;
}

export interface WaitlistBoard {
  entries: WaitlistEntry[];
  tables: WaitlistTable[];
}

const byLabel = (a: WaitlistTable, b: WaitlistTable): number =>
  a.label.localeCompare(b.label, undefined, { numeric: true });

/** Free tables nobody has been called to, except by `entry` itself. */
export function openTables(board: WaitlistBoard, entry?: string): WaitlistTable[] {
  const held = new Set(board.entries.filter(e => e.status === "called" && e.id !== entry).map(e => e.table_id));
  return board.tables.filter(table => !table.busy && !held.has(table.id)).sort(byLabel);
}

/**
 * Which free table to offer each waiting group: the first group in line that
 * fits gets the smallest table that holds it, and a table is offered once. A
 * table nobody told the seats of is never suggested, only offered by hand.
 */
export function suggestTables(board: WaitlistBoard): Map<string, WaitlistTable> {
  const free = openTables(board).filter(table => table.seats !== null)
    .sort((a, b) => a.seats! - b.seats! || byLabel(a, b));
  const suggested = new Map<string, WaitlistTable>();
  for (const entry of board.entries) {
    if (entry.status !== "waiting") continue;
    const at = free.findIndex(table => table.seats! >= entry.party);
    if (at >= 0) suggested.set(entry.id, free.splice(at, 1)[0]);
  }
  return suggested;
}

/** A name as it is stored, or null when there is none. */
export function cleanWaitlistName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Control characters break the row, and Postgres refuses a NUL outright.
  const name = [...value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()]
    .slice(0, WAITLIST_NAME_MAX).join("").trim();
  return name || null;
}

/** A whole number of people the table could hold, or null. */
export function cleanPartySize(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= WAITLIST_PARTY_MAX ? value : null;
}
