import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { POST } from "../route";

const { rpc, sendMail, logEvent } = vi.hoisted(() => ({ rpc: vi.fn(), sendMail: vi.fn(), logEvent: vi.fn() }));
const userId = "00000000-0000-4000-8000-000000000001";
vi.mock("@/lib/api-guard", () => ({ actingOwner: async () => ({ restaurantId: "r1", email: "owner@example.test", userId }) }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: async () => false }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/mail", () => ({ sendMail }));
vi.mock("@/lib/activity-log", () => ({ logEvent }));

it("binds the add to the verified owner and sends no confirmation if ownership changed", async () => {
  rpc.mockResolvedValue({ data: "forbidden", error: null });
  const response = await POST(new NextRequest("https://test.example/api/settings/digest-recipients", {
    method: "POST", body: JSON.stringify({ email: "outside@example.com", userId: "body-user" }),
  }));
  expect(rpc).toHaveBeenCalledExactlyOnceWith("add_digest_recipient_v2", expect.objectContaining({
    p_restaurant: "r1", p_email: "outside@example.com", p_actor: "owner@example.test", p_actor_id: userId,
  }));
  expect(response.status).toBe(403);
  expect(logEvent).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
});
