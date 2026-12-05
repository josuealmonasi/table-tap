import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PATCH, POST } from "../route";

const { restaurant, list, rpc, update, getOwner, sendMail } = vi.hoisted(() => ({
  restaurant: vi.fn(), list: vi.fn(), rpc: vi.fn(), update: vi.fn(), getOwner: vi.fn(), sendMail: vi.fn(),
}));
vi.mock("@/lib/api-guard", () => ({ actingManager: async () => ({ restaurantId: "r1", email: "manager@example.test" }) }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => ({ limits: { allows_inventory: true }, status: "active" }) }));
vi.mock("@/lib/public-menu-cache", () => ({ invalidatePublicMenu: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: async () => false }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/mail", () => ({ sendMail }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc, auth: { admin: { getUserById: getOwner } },
  from: (table: string) => {
    const query = {
      select: () => query, eq: () => query, order: () => query,
      single: restaurant, returns: list, maybeSingle: async () => ({ data: { id: "r1" } }),
      update: (data: unknown) => { update(table, data); return query; },
    };
    return query;
  },
}) }));

const req = (method: string, body: unknown) => new NextRequest("https://example.test/api/stock-email", {
  method, body: JSON.stringify(body),
});

beforeEach(() => {
  vi.resetAllMocks();
  restaurant.mockResolvedValue({ data: { name: "Bistro", owner_id: "owner", stock_email: { enabled: false } } });
  list.mockResolvedValue({ data: [] });
  getOwner.mockResolvedValue({ data: { user: { email: "Owner@example.test" } } });
  rpc.mockResolvedValue({ data: "confirmed" });
  sendMail.mockResolvedValue({ sent: true });
});

it("enables an empty list for the restaurant owner when changed by a manager", async () => {
  const response = await PATCH(req("PATCH", { enabled: true }));
  expect(response.status).toBe(200);
  expect(getOwner).toHaveBeenCalledWith("owner");
  expect(rpc).toHaveBeenCalledWith("add_stock_email_recipient_v1", expect.objectContaining({
    p_restaurant: "r1", p_email: "owner@example.test", p_actor: "manager@example.test",
  }));
  expect(update).toHaveBeenCalledWith("restaurants", { stock_email: { enabled: true } });
  expect(sendMail).not.toHaveBeenCalled();
});

it("does not re-add an unsubscribed owner when editing an enabled schedule", async () => {
  restaurant.mockResolvedValue({ data: { name: "Bistro", owner_id: "owner", stock_email: { enabled: true } } });
  expect((await PATCH(req("PATCH", { enabled: true, hour: 12 }))).status).toBe(200);
  expect(rpc).not.toHaveBeenCalled();
});

it("emails a confirmation link to a new outside address", async () => {
  rpc.mockResolvedValue({ data: "added" });
  const response = await POST(req("POST", { email: "guest@example.com", restaurantId: "spoofed" }));
  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("add_stock_email_recipient_v1", expect.objectContaining({
    p_restaurant: "r1", p_email: "guest@example.com", p_confirm_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
  }));
  expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
    to: "guest@example.com", text: expect.stringMatching(/https:\/\/example\.test\/stock-email\/confirm\?t=[\w-]{43}/),
  }));
});
