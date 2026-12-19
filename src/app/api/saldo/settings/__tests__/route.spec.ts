import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SALDO_PILOT_CAPS } from "@/lib/saldo/types";

const mocks = vi.hoisted(() => ({ owner: vi.fn(), limited: vi.fn(), configure: vi.fn(), row: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingOwner: mocks.owner }));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "ip", isRateLimited: mocks.limited }));
vi.mock("@/lib/saldo/controls", () => ({ configureSaldo: mocks.configure }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.row }) }) }) }) }));
vi.mock("@/lib/api-error", async () => {
  const { NextResponse } = await import("next/server");
  return { apiError: async (key: string, status: number) => NextResponse.json({ error: key }, { status }) };
});
import { POST } from "../route";

const R = "123e4567-e89b-42d3-a456-426614174000", key = "a-request-key";
const send = async (body: object) => {
  const res = await POST(new NextRequest("https://test/api", { method: "POST", body: JSON.stringify(body) }));
  return [res.status, (await res.json()).error ?? null];
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.owner.mockResolvedValue({ restaurantId: R, userId: "owner" });
  mocks.limited.mockResolvedValue(false);
  mocks.row.mockResolvedValue({ data: null, error: null });
  mocks.configure.mockResolvedValue({ ok: true, data: { settings: { enabled: true, ...SALDO_PILOT_CAPS }, replayed: false } });
  vi.stubEnv("SALDO_PILOT_RESTAURANTS", "");
});
afterEach(() => vi.unstubAllEnvs());

it("switches on only a restaurant on the pilot list", async () => {
  expect(await send({ enabled: true, key })).toEqual([409, "apiErr.saldoSettingsPilot"]);
  expect(mocks.configure).not.toHaveBeenCalled();
  vi.stubEnv("SALDO_PILOT_RESTAURANTS", R);
  expect(await send({ enabled: true, key })).toEqual([200, null]);
  expect(mocks.configure.mock.calls[0].slice(1)).toEqual([R, "owner", true, null, key]);
});

it("switches off, and changes limits while on, outside the list", async () => {
  expect(await send({ enabled: false, key })).toEqual([200, null]);
  mocks.row.mockResolvedValueOnce({ data: { enabled: true }, error: null });
  expect(await send({ enabled: true, caps: SALDO_PILOT_CAPS, key })).toEqual([200, null]);
  mocks.row.mockResolvedValueOnce({ data: null, error: { message: "down" } });
  expect((await send({ enabled: true, key }))[0]).toBe(500);
  expect(mocks.configure).toHaveBeenCalledTimes(2);
});

it("refuses anyone but the owner, too many tries, and a request that is not whole", async () => {
  mocks.owner.mockResolvedValueOnce(null);
  expect((await send({ enabled: false, key }))[0]).toBe(403);
  mocks.limited.mockResolvedValueOnce(true);
  expect((await send({ enabled: false, key }))[0]).toBe(429);
  for (const body of [{}, { enabled: "yes", key }, { enabled: false }, { enabled: false, caps: { max_load_cents: 1.5 }, key }, { enabled: false, caps: null, key }]) {
    expect((await send(body))[0]).toBe(400);
  }
  expect(mocks.configure).not.toHaveBeenCalled();
});

it("says why the database said no", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const [refusal, status] of [["role", 403], ["plan", 409], ["caps", 400], ["key_reused", 500]] as const) {
    mocks.configure.mockResolvedValueOnce({ ok: false, refusal });
    expect((await send({ enabled: false, key }))[0]).toBe(status);
  }
});
