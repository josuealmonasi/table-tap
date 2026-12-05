import { beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
export const id = "00000000-0000-4000-8000-000000000001";
export const ref = "00000000-0000-4000-8000-000000000002";
export const newer = "00000000-0000-4000-8000-000000000003";
const state = vi.hoisted(() => ({ current: "", rows: new Map<string, unknown>(), movement: 0 }));
export { state };
vi.mock("@/lib/held-cash", () => ({ heldCashWaiting: async () => 0 }));
vi.mock("@/lib/api-guard", () => ({ actingStaff: async () => ({ restaurantId: "r", role: "owner", email: "owner" }), actingManager: async () => ({ restaurantId: "r", role: "owner", email: "owner" }) }));
vi.mock("@/lib/costs/guard", async original => ({ ...await original<typeof import("@/lib/costs/guard")>(), costsBlocks: async () => null }));
vi.mock("@/lib/activity-log", () => ({ logEvent: async () => {} }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => Response.json({ error }, { status }) }));
vi.mock("@/lib/cash-shift-server", () => ({ openShift: async () => state.current ? { id: state.current } : null }));
vi.mock("@/lib/costs/charged-currency", () => ({ chargedCurrency: async () => "MXN" }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: () => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { name: "Milk", unit_cost: 1, pack_size: 1000, currency: "MXN" } }) }; return q;
  },
  rpc: async (name: string, args: Record<string, unknown>) => {
    name = name.replace(/_once$/, "");
    const key = args.p_ref ? `${name}:${args.p_shift ?? ""}:${args.p_ref}` : crypto.randomUUID();
    if (state.rows.has(key)) return { data: state.rows.get(key), error: null };
    if (name === "close_cash_shift" && args.p_shift !== state.current) return { data: null, error: null };
    const data = name === "record_ingredient_counts_v2" ? [{ ingredient_id: id, counted: 1000, expected: 1000 + state.movement, movement_cutoff: state.movement }]
      : name === "create_cash_withdrawal" ? { id: crypto.randomUUID(), currency: "MXN" }
      : name === "close_cash_shift" ? { id: args.p_shift, counted: args.p_counted, expected: 100, difference: 0, currency: "MXN" }
      : crypto.randomUUID();
    state.rows.set(key, data);
    if (name === "close_cash_shift") state.current = "";
    return { data, error: null };
  },
}) }));

export const req = (body: object) => new NextRequest("https://test/api", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => { state.current = id; state.rows.clear(); state.movement = 0; });
