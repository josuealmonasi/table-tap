import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const state = vi.hoisted(() => ({
  rpc: vi.fn(), staff: vi.fn(), restaurant: vi.fn(), log: vi.fn(),
  opened: vi.fn(), print: vi.fn(), accounts: vi.fn(),
}));
vi.mock("@/lib/api-guard", () => ({ actingOwner: async () => ({ restaurantId: "restaurant", email: "owner@test.com", userId: "owner" }) }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => NextResponse.json({ error }, { status }) }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => ({ limits: {} }) }));
vi.mock("@/lib/user-log", () => ({ logUserChange: state.log }));
vi.mock("@/lib/staff-removal", () => ({
  accountsOpenedBy: state.opened, rotatePrintToken: state.print, rotateAccountCodes: state.accounts,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: state.rpc,
  from: (table: string) => {
    const result = table === "staff" ? state.staff : state.restaurant;
    const q = { select: () => q, eq: () => q, single: result, maybeSingle: result };
    return q;
  },
}) }));

import { DELETE, GET, PATCH } from "../route";
import { readFileSync } from "node:fs";

const endpoint = "https://tabletap.shop/api/staff";
const patch = () => PATCH(new NextRequest(endpoint, { method: "PATCH", body: JSON.stringify({ id: "member", role: "owner" }) }));
const remove = () => DELETE(new NextRequest(endpoint, {
  method: "DELETE", body: JSON.stringify({ id: "member", resetPrinter: true, resetAccounts: true }),
}));
const preview = () => GET(new NextRequest(`${endpoint}?removal=member`));

beforeEach(() => {
  vi.resetAllMocks();
  state.staff.mockResolvedValue({ data: { id: "member", email: "crew@test.com", restaurant_id: "restaurant", role: "manager" } });
  state.restaurant.mockResolvedValue({ data: { print_token: "printer" } });
  state.opened.mockResolvedValue(["account"]);
});

it("rejects a role change when the write transaction no longer recognizes the owner", async () => {
  state.rpc.mockResolvedValue({ data: { outcome: "forbidden" } });
  expect((await patch()).status).toBe(403);
  expect(state.rpc).toHaveBeenCalledExactlyOnceWith("change_staff_role_v1", {
    p_restaurant: "restaurant", p_actor: "owner", p_member: "member", p_role: "owner",
  });
  expect(state.log).not.toHaveBeenCalled();
});

it("returns the owner-cap refusal from the database on promotion", async () => {
  state.rpc.mockResolvedValue({ error: { code: "23514", message: "tt_staff_owner_cap" } });
  const response = await patch();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "apiErr.ownerCap" });
});

it("rejects removal and skips resets after the acting owner loses authority", async () => {
  state.rpc.mockResolvedValue({ data: { outcome: "forbidden" } });
  expect((await remove()).status).toBe(403);
  expect(state.rpc).toHaveBeenCalledExactlyOnceWith("remove_staff_login_v1", {
    p_restaurant: "restaurant", p_actor: "owner", p_member: "member",
  });
  expect(state.log).not.toHaveBeenCalled();
  expect(state.print).not.toHaveBeenCalled();
  expect(state.accounts).not.toHaveBeenCalled();
});

it("returns the chosen credential resets after a full login removal", async () => {
  state.rpc.mockResolvedValue({ data: { outcome: "removed", role: "manager", email: "crew@test.com" } });
  state.print.mockResolvedValue("new-printer");
  state.accounts.mockResolvedValue([{ id: "account", name: "Guest", code: "NEWCODE" }]);
  const response = await remove();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    ok: true, printerToken: "new-printer", printerReset: true, accountsReset: true,
    accounts: [{ id: "account", name: "Guest", code: "NEWCODE" }],
  });
  expect(state.log).toHaveBeenCalledWith("restaurant", "owner@test.com", "deleted", "manager", "crew@test.com");
  expect(state.rpc).toHaveBeenCalledBefore(state.print);
  expect(state.rpc).toHaveBeenCalledBefore(state.accounts);
});

it.each(["staff", "restaurant", "opened"] as const)("reports a failed %s preview read", async read => {
  if (read === "opened") state.opened.mockRejectedValue(new Error("log read unavailable"));
  else state[read].mockResolvedValue({ data: null, error: { message: "unavailable" } });
  expect((await preview()).status).toBe(503);
});

it("returns an empty preview only after its reads succeed", async () => {
  state.restaurant.mockResolvedValue({ data: { print_token: null } });
  state.opened.mockResolvedValue([]);
  const response = await preview();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ printer: false, accountsOpened: 0, role: "manager" });
});

const read = (file: string) => readFileSync(file, "utf8");

it("a role change is frozen with a locked subscription, like an invitation", () => {
  const patch = read("src/app/api/staff/route.ts").split("export async function PATCH")[1].split("export async function")[0];
  expect(patch.indexOf("frozenBlocks(actor.restaurantId)")).toBeGreaterThan(-1);
  expect(patch.indexOf("frozenBlocks(")).toBeLessThan(patch.indexOf('rpc("change_staff_role_v1"'));
});

it("removal resets the printer link and the opened accounts' links only when asked, after the login goes", () => {
  const staff = read("src/app/api/staff/route.ts");
  const del = staff.slice(staff.indexOf("export async function DELETE"));
  expect(del.indexOf('rpc("remove_staff_login_v1"')).toBeGreaterThan(-1);
  expect(del.indexOf('rpc("remove_staff_login_v1"')).toBeLessThan(del.indexOf("rotatePrintToken("));
  expect(del).toContain("body.resetPrinter === true ? await rotatePrintToken(");
  expect(del).toContain("accountsOpenedBy(actor.restaurantId, member.email)");
});
