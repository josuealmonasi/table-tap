import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Order ahead's settings: the owner sets everything; a manager may switch it
// and change the preparation time, never the hours (owner decision). The
// Settings card hides the hours editor from a manager; this is the server.

const mock = vi.hoisted(() => ({
  role: "manager" as "owner" | "manager",
  save: vi.fn(async (): Promise<Response | null> => null),
}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }), rpc: async () => ({ data: false, error: null }) }),
}));
vi.mock("@/lib/api-guard", () => ({ actingManager: async () => ({ role: mock.role, restaurantId: "r", email: "x@example.com" }) }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null, planBlocks: async () => null }));
vi.mock("@/lib/activity-log", () => ({ logEvent: async () => {} }));
vi.mock("@/lib/public-menu-cache", () => ({ invalidatePublicMenu: () => {} }));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "ip", isRateLimited: async () => false }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status = 400) => Response.json({ error }, { status }) }));
vi.mock("@/lib/pickup-settings", async original => ({
  ...await original<typeof import("@/lib/pickup-settings")>(),
  savePickupSettings: mock.save,
}));

const { POST } = await import("@/app/api/settings/route");
const post = (body: object) => POST(new NextRequest("http://localhost/api/settings", { method: "POST", body: JSON.stringify(body) }));
const lunch = { enabled: true, rules: [{ days: [1, 2], allDay: false, start: "12:00", end: "16:00" }] };

beforeEach(() => { vi.clearAllMocks(); mock.role = "manager"; });

it("refuses a manager's pickup hours before saving anything", async () => {
  const res = await post({ pickup_hours: lunch });
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "apiErr.settingNotAllowed" });
  // Sent beside the switch, the hours still sink the whole save.
  expect((await post({ pickup_enabled: true, pickup_hours: lunch })).status).toBe(403);
  expect(mock.save).not.toHaveBeenCalled();
});

it("lets a manager switch pickup and change the preparation time", async () => {
  expect((await post({ pickup_enabled: false })).status).toBe(200);
  expect((await post({ pickup_prep_minutes: 30 })).status).toBe(200);
  expect(mock.save.mock.calls.map(c => (c as unknown[])[2])).toEqual([{ pickup_enabled: false }, { pickup_prep_minutes: 30 }]);
});

it("lets the owner set all three, and passes the server's refusal back unchanged", async () => {
  mock.role = "owner";
  expect((await post({ pickup_enabled: true, pickup_prep_minutes: 25, pickup_hours: lunch })).status).toBe(200);
  expect((mock.save.mock.calls[0] as unknown[])[2]).toEqual({ pickup_enabled: true, pickup_prep_minutes: 25, pickup_hours: lunch });
  mock.save.mockResolvedValueOnce(Response.json({ error: "apiErr.pickupNeedsHours" }, { status: 409 }));
  const res = await post({ pickup_enabled: true });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "apiErr.pickupNeedsHours" });
});
