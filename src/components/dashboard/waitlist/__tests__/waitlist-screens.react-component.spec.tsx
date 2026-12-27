import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import type { WaitlistEntry, WaitlistPlace } from "@/lib/waitlist";

const es = (key: string, vars?: Record<string, string | number>): string => translate(messagesFor("es"), key, vars);
const phone = vi.hoisted(() => ({ answer: null as null | { open: boolean; place: WaitlistPlace | null }, unread: false }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => es, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => vi.fn() }));
// The dialog leaves through a portal, which a server render has not got.
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: ({ open, title, children }: { open: boolean; title?: string; children: React.ReactNode }) => open ? <div role="dialog">{title}{children}</div> : null }));
vi.mock("@/hooks/useWaitlistPlace", () => ({ useWaitlistPlace: () => ({ ...phone, busy: false, error: null, join: vi.fn(), leave: vi.fn() }) }));
vi.mock("@/hooks/useWaitlistBoard", () => ({ useWaitlistBoard: (initial: object) => ({ ...initial, stale: false, busy: false, act: vi.fn() }) }));
import WaitlistNotice from "@/components/customer/WaitlistNotice.react-component";
import WaitlistPanel from "../WaitlistPanel.react-component";
import WaitlistTablePicker from "../WaitlistTablePicker.react-component";

beforeEach(() => { vi.stubGlobal("React", React); phone.answer = null; phone.unread = false; });
const place = (over: Partial<WaitlistPlace>): WaitlistPlace => ({ status: "waiting", name: "Ana", party: 2, ahead: 0, tableLabel: null, tableUrl: null, ...over });
const notice = (key: string | null = "a".repeat(32)) => renderToStaticMarkup(<WaitlistNotice restaurantId="r" joinKey={key} />);
const entry = (over: Partial<WaitlistEntry> = {}): WaitlistEntry => ({ id: "e", name: "Ana", party: 4, status: "waiting", created_at: "2026-12-28T20:00:00Z", called_at: null, table_id: null, phone: true, ...over });
const tables = [{ id: "t1", label: "1", seats: 4, busy: false }, { id: "t2", label: "2", seats: 2, busy: false }];
const panel = (entries: WaitlistEntry[], over = {}) => renderToStaticMarkup(
  <WaitlistPanel restaurantName="Bistró" canSetSeats initial={{ open: true, qr: null, board: { entries, tables }, ...over }} />);

describe("what the waiting phone reads", () => {
  it("offers the form only with a scanned code on an open list", () => {
    phone.answer = { open: true, place: null };
    expect(notice()).toContain(es("waitlist.join"));
    expect(notice(null)).toContain(es("waitlist.scan"));
    phone.answer = { open: false, place: null };
    expect(notice()).toContain(es("waitlist.closed"));
    expect(notice()).not.toContain("<form");
  });
  it("counts the groups ahead, and never promises minutes", () => {
    phone.answer = { open: true, place: place({ ahead: 0 }) };
    expect(notice()).toContain(es("waitlist.next"));
    phone.answer = { open: true, place: place({ ahead: 1 }) };
    expect(notice()).toContain(es("waitlist.aheadOne"));
    phone.answer = { open: true, place: place({ ahead: 3 }) };
    expect(notice()).toContain(es("waitlist.ahead", { n: 3 }));
    expect(notice()).not.toMatch(/minuto/);
  });
  it("names the table when it is ready, and opens it once seated", () => {
    phone.answer = { open: true, place: place({ status: "called", tableLabel: "4" }) };
    expect(notice()).toContain(es("waitlist.ready", { table: "4" }));
    // Over an open cart too, where the card cannot be seen.
    expect(notice()).toContain('role="dialog"');
    phone.answer = { open: true, place: place({ status: "seated", tableLabel: "4", tableUrl: "/r/r/t/t4" }) };
    expect(notice()).toContain('href="/r/r/t/t4"');
  });
  it("says it could not look, instead of showing no place", () => {
    phone.unread = true;
    expect(notice()).toContain(es("waitlist.unread"));
  });
});

describe("what staff see", () => {
  it("offers the table that fits, and says who has no phone", () => {
    const html = panel([entry(), entry({ id: "f", name: "Luis", party: 9, phone: false })]);
    expect(html).toContain(es("waitlist.callTo", { table: "1" }));
    expect(html).toContain(es("waitlist.pickTable"));
    expect(html).toContain(es("waitlist.noPhone"));
  });
  it("asks a called group's next step: seat it, or it never came", () => {
    const html = panel([entry({ status: "called", table_id: "t1", called_at: "2026-12-28T20:10:00Z" })]);
    expect(html).toContain(es("waitlist.seat"));
    expect(html).toContain(es("waitlist.noShow"));
    expect(html).not.toContain(es("waitlist.remove"));
  });
  it("keeps showing who already waited after the list is switched off", () => {
    expect(panel([entry()], { open: false })).toContain(es("waitlist.closedStill"));
    expect(panel([], { open: false })).toContain(es("waitlist.offTitle"));
  });
  it("shows the kitchen no list at all", () => {
    const html = panel([], { board: null });
    expect(html).not.toContain(es("waitlist.addGroup"));
    expect(html).not.toContain(es("waitlist.nobody"));
  });
  it("puts tables that are too small last, and says so", () => {
    const html = renderToStaticMarkup(<WaitlistTablePicker entry={entry()} tables={[tables[1], tables[0]]} busy={false} onPlace={vi.fn()} />);
    expect(html.indexOf(es("waitlist.seatsFew", { n: 2 }))).toBeGreaterThan(html.indexOf(es("waitlist.seats", { n: 4 })));
  });
});
