import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { passwordResetBinding } from "@/lib/password-reset-binding";
import { POST } from "../route";

const auth = vi.hoisted(() => ({ getClaims: vi.fn(), updateUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "ip", isRateLimited: async () => false }));
vi.mock("@/lib/api-error", () => ({
  apiError: async (error: string, status: number) => Response.json({ error }, { status }),
}));

const original = { sub: "owner-a", session_id: "session-a" };
const password = "New password";
const submit = (binding: string | null, site = "same-origin") => POST(new NextRequest(
  "https://tabletap.shop/api/password-reset/confirm",
  { method: "POST", headers: { "sec-fetch-site": site }, body: JSON.stringify({ binding, password }) },
));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-reset-key");
  auth.getClaims.mockResolvedValue({ data: { claims: original } });
  auth.updateUser.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["a different account", { sub: "owner-b", session_id: "session-b" }],
  ["a new session for the same account", { sub: "owner-a", session_id: "session-b" }],
  ["a signed-out browser", undefined],
])("refuses the verified link after switching to %s", async (_label, claims) => {
  auth.getClaims.mockResolvedValue({ data: claims ? { claims } : null });
  expect((await submit(passwordResetBinding(original))).status).toBe(410);
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("uses the original session even after its access token has refreshed", async () => {
  auth.getClaims.mockResolvedValue({ data: { claims: { ...original, exp: 9999999999 } } });
  expect((await submit(passwordResetBinding(original))).status).toBe(200);
  expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith({ password });
});

it("refuses a signed-in browser without the binding from the verified link", async () => {
  expect((await submit("a".repeat(64))).status).toBe(410);
  expect((await submit(null)).status).toBe(410);
  expect(auth.updateUser).not.toHaveBeenCalled();
});

it("refuses cross-site posts before contacting Auth", async () => {
  expect((await submit(passwordResetBinding(original), "cross-site")).status).toBe(403);
  expect(auth.getClaims).not.toHaveBeenCalled();
  expect(auth.updateUser).not.toHaveBeenCalled();
});
