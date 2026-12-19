import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Opening a shift runs under the money lock (paths audit #6): the route calls
// open_cash_shift_v2 instead of inserting, and the function stamps its own time
// after the lock so it cannot start before a close that came first. The
// dialog's reference makes a retry return the shift it opened (bl39 #5).
const REF = "00000000-0000-4000-8000-000000000007";
type Answer = { id: string; replayed: boolean; closed: boolean } | null;
const state = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  answer: null as { id: string; replayed: boolean; closed: boolean } | null,
  error: null as { code: string } | null,
  logs: 0,
}));
vi.mock("@/lib/held-cash", () => ({ heldCashWaiting: async () => 0 }));
vi.mock("@/lib/api-guard", () => ({ actingStaff: async () => ({ restaurantId: "r", email: "cashier", role: "cashier" }) }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number, _vars?: unknown, extra?: Record<string, unknown>) => Response.json({ ...extra, error }, { status }) }));
vi.mock("@/lib/activity-log", () => ({ logEvent: async () => { state.logs++; } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: async (name: string, args: Record<string, unknown>) => {
    state.calls.push({ name, args });
    return { data: state.error ? null : state.answer, error: state.error };
  },
  from: () => { throw new Error("opening a shift must not insert directly"); },
}) }));
const route = await import("@/app/api/cash-shift/route");
const open = (body: Record<string, unknown> = { action: "open", amount: 500, currency: "MXN", ref: REF }) =>
  route.POST(new NextRequest("https://test/api/cash-shift", { method: "POST", body: JSON.stringify(body) }));
const fresh: Answer = { id: "s1", replayed: false, closed: false };
beforeEach(() => { state.calls.length = 0; state.answer = fresh; state.error = null; state.logs = 0; });

it("opens through open_cash_shift_v3 with the dialog's reference and currency, never a direct insert", async () => {
  const res = await open();
  expect(await res.json()).toEqual({ ok: true, id: "s1", closed: false });
  expect(state.calls).toEqual([{ name: "open_cash_shift_v3", args: { p_restaurant: "r", p_actor: "cashier", p_amount: 500, p_ref: REF, p_currency: "MXN" } }]);
  expect(state.logs).toBe(1);
});

it("bl39 #5: a delayed retry returns the original shift, closed since, and logs no second opening", async () => {
  state.answer = { id: "s1", replayed: true, closed: true };
  const res = await open();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, id: "s1", closed: true });
  expect(state.logs).toBe(0);
});

it("sweep-bills 4: a currency switch while the cash was counted opens nothing and says which currency", async () => {
  state.answer = { outcome: "currency_changed", currency: "USD" } as never;
  const res = await open();
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: "apiErr.shiftCurrencyChanged", currency: "USD" });
  expect(state.logs).toBe(0);
});

it("sweep-bills 4: v3 checks the currency under the lock, after a replay and before opening", () => {
  const sql = readFileSync("supabase/schema.sql", "utf8");
  const v3 = sql.split("create or replace function public.open_cash_shift_v3(")[1]!.split("$$;")[0]!;
  expect(v3).toContain("p_currency text)\n");
  const lock = v3.indexOf("lock_restaurant_money"), replay = v3.indexOf("open_ref = p_ref"), check = v3.indexOf("v_currency is distinct from p_currency");
  expect(lock).toBeGreaterThan(-1);
  expect(replay).toBeGreaterThan(lock);
  expect(check).toBeGreaterThan(replay);
});

it("refuses an opening without a reference", async () => {
  const res = await open({ action: "open", amount: 500 });
  expect(res.status).toBe(400);
  expect(state.calls).toEqual([]);
});

it("the same reference with another amount is a conflict", async () => {
  state.error = { code: "PT409" };
  expect((await (await open()).json()).error).toBe("apiErr.retryConflict");
});

it("answers 'already open' when another shift is open", async () => {
  state.answer = null;
  const res = await open();
  expect(res.status).toBe(409);
  expect((await res.json()).error).toBe("apiErr.shiftAlreadyOpen");
});

it("takes the money lock, finds the reference, then stamps the opening", () => {
  const sql = readFileSync("supabase/schema.sql", "utf8");
  for (const name of ["open_cash_shift(", "open_cash_shift_v2("]) {
    const fn = sql.split(`create or replace function public.${name}`)[1]!.split("$$;")[0]!;
    expect(fn.indexOf("perform public.lock_restaurant_money(p_restaurant);")).toBeGreaterThan(-1);
    expect(fn.indexOf("clock_timestamp()")).toBeGreaterThan(fn.indexOf("lock_restaurant_money"));
  }
  const v2 = sql.split("create or replace function public.open_cash_shift_v2(")[1]!.split("$$;")[0]!;
  expect(v2.indexOf("open_ref = p_ref")).toBeLessThan(v2.indexOf("closed_at is null"));
  expect(sql).toContain("create unique index if not exists cash_shifts_open_once on cash_shifts(restaurant_id, open_ref) where open_ref is not null;");
  // The new parameter is required: no default.
  expect(sql).toContain("open_cash_shift_v2(p_restaurant uuid, p_actor text, p_amount numeric, p_ref uuid)\n");
});

it("the dialog keeps one reference for an opening until it gets a definite answer", () => {
  const dialog = readFileSync("src/components/dashboard/cash/CashMovementDialog.react-component.tsx", "utf8");
  expect(dialog).toContain("openRef.current = crypto.randomUUID();\n      openDraft.current = { amount, currency: reviewedShift.currency };");
  expect(dialog).toContain('JSON.stringify({ action: "open", amount: openDraft.current?.amount, currency: openDraft.current?.currency, ref: openRef.current })');
  expect(dialog).toContain("(res.ok || [400, 403, 409].includes(res.status))) { openRef.current = null; openDraft.current = null; }");
});

it("reviewbills 4: a tab that sends no currency is told to reload, and opens nothing", async () => {
  state.answer = { outcome: "reload" } as never;
  const res = await open({ action: "open", amount: 500, ref: REF });
  expect(res.status).toBe(409);
  expect((await res.json()).error).toBe("apiErr.shiftReload");
  expect(state.calls[0]!.args.p_currency).toBeNull();
});

it("reviewbills 4: v3 holds the restaurant row through the insert and checks a replay's currency", () => {
  const sql = readFileSync("supabase/schema.sql", "utf8");
  const v3 = sql.split("create or replace function public.open_cash_shift_v3(")[1]!.split("$$;")[0]!;
  expect(v3).toContain("select currency into v_currency from restaurants where id = p_restaurant for share;");
  expect(v3).toMatch(/p_currency is distinct from v_saved then\s+raise exception 'reference belongs to another opening' using errcode = 'PT409'/);
});
