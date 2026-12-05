import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PATCH, POST } from "../route";

const { actor, getPlan, restaurant, list, rpc, update, getOwner, sendMail } = vi.hoisted(() => ({
  actor: vi.fn(), getPlan: vi.fn(), restaurant: vi.fn(), list: vi.fn(), rpc: vi.fn(), update: vi.fn(), getOwner: vi.fn(), sendMail: vi.fn(),
}));
const getLocale = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-guard", () => ({ actingManagerWithRestaurant: actor }));
vi.mock("@/lib/plan-server", () => ({ getPlan }));
vi.mock("@/lib/public-menu-cache", () => ({ invalidatePublicMenu: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: async () => false }));
vi.mock("@/lib/i18n/server", () => ({ getLocale }));
vi.mock("@/lib/mail", () => ({ sendMail }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc, auth: { admin: { getUserById: getOwner } },
  from: (table: string) => {
    let offset = 0;
    const query = {
      select: () => query, eq: () => query, order: () => query,
      range: (from: number) => { offset = from; return query; },
      single: restaurant, returns: () => offset === 0 ? list() : Promise.resolve({ data: [] }),
      maybeSingle: async () => ({ data: { id: "r1" } }),
      update: (data: unknown) => { update(table, data); return query; },
    };
    return query;
  },
}) }));

const req = (method: string, body: unknown) => new NextRequest("https://example.test/api/stock-email", {
  method, body: JSON.stringify(body),
});
const manager = { restaurantId: "r1", email: "manager@example.test", userId: "manager-id", role: "manager" };

beforeEach(() => {
  vi.resetAllMocks();
  getLocale.mockResolvedValue("en");
  actor.mockResolvedValue({ actor: manager, userId: manager.userId });
  getPlan.mockResolvedValue({ limits: { allows_inventory: true }, status: "active" });
  restaurant.mockResolvedValue({ data: { name: "Bistro", owner_id: "owner", stock_email: { enabled: false } } });
  list.mockResolvedValue({ data: [] });
  getOwner.mockResolvedValue({ data: { user: { email: "Owner@example.test", email_confirmed_at: "2026-12-02" } } });
  rpc.mockResolvedValue({ data: "confirmed" });
  sendMail.mockResolvedValue({ sent: true });
});

it("enables an empty list for the restaurant owner when changed by a manager", async () => {
  const response = await PATCH(req("PATCH", { enabled: true }));
  expect(response.status).toBe(200);
  expect(getOwner).toHaveBeenCalledWith("owner");
  expect(rpc).toHaveBeenCalledWith("add_stock_email_recipient_v2", expect.objectContaining({
    p_restaurant: "r1", p_email: "owner@example.test", p_actor: "manager@example.test", p_actor_user: "manager-id",
  }));
  expect(update).toHaveBeenCalledWith("restaurants", { stock_email: { enabled: true } });
  expect(sendMail).not.toHaveBeenCalled();
});

it("does not re-add an unsubscribed owner when editing an enabled schedule", async () => {
  restaurant.mockResolvedValue({ data: { name: "Bistro", owner_id: "owner", stock_email: { enabled: true } } });
  expect((await PATCH(req("PATCH", { enabled: true, hour: 12 }))).status).toBe(200);
  expect(rpc).not.toHaveBeenCalled();
});

it("keeps a stopped owner unsubscribed when enabling the schedule", async () => {
  list.mockResolvedValue({ data: [{ status: "stopped", email: "owner@example.test" }] });
  expect((await PATCH(req("PATCH", { enabled: true }))).status).toBe(200);
  expect(getOwner).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

it("passes the signed-in user to v2 and maps a demotion to 403 without inviting", async () => {
  rpc.mockResolvedValue({ data: "forbidden" });
  const response = await POST(req("POST", { email: "guest@example.com", userId: "spoofed" }));
  expect(response.status).toBe(403);
  expect(rpc).toHaveBeenCalledWith("add_stock_email_recipient_v2", expect.objectContaining({ p_actor_user: "manager-id" }));
  expect(sendMail).not.toHaveBeenCalled();
});

it("emails a confirmation link to a new outside address", async () => {
  rpc.mockResolvedValue({ data: "added" });
  const response = await POST(req("POST", { email: "guest@example.com", restaurantId: "spoofed" }));
  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("add_stock_email_recipient_v2", expect.objectContaining({
    p_restaurant: "r1", p_email: "guest@example.com", p_confirm_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
  }));
  expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
    to: "guest@example.com", text: expect.stringMatching(/https:\/\/example\.test\/stock-email\/confirm\?t=[\w-]{43}/),
  }));
});

it.each([
  ["en", "Select at least one inventory section included in your plan."],
  ["es", "Selecciona al menos una sección de inventario incluida en tu plan."],
])("rejects an enabled report with no selected entitled section in %s", async (locale, error) => {
  getLocale.mockResolvedValue(locale);
  const response = await PATCH(req("PATCH", { enabled: true, products: false, ingredients: true }));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error });
  expect(update).not.toHaveBeenCalled();
});

it("allows only the owner to switch off a locked schedule and preserves its other settings", async () => {
  getPlan.mockResolvedValue({ limits: { allows_inventory: true }, status: "locked" });
  restaurant.mockResolvedValue({ data: { name: "Bistro", owner_id: "owner", stock_email: { enabled: true, hour: 10 } } });
  expect((await PATCH(req("PATCH", { enabled: false }))).status).toBe(402);
  actor.mockResolvedValue({ actor: { ...manager, role: "owner" }, userId: "owner" });
  expect((await PATCH(req("PATCH", { enabled: true, hour: 12 }))).status).toBe(402);
  expect((await PATCH(req("PATCH", { enabled: false, hour: 22 }))).status).toBe(200);
  expect(update).toHaveBeenCalledExactlyOnceWith("restaurants", { stock_email: { enabled: false, hour: 10 } });
});
