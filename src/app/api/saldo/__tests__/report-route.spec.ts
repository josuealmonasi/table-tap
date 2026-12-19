import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ manager: vi.fn(), limited: vi.fn(), zone: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingManagerWithRestaurant: mocks.manager }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: mocks.limited }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.zone }) }) }),
}) }));
vi.mock("@/lib/saldo/balance-report", async original => ({ ...(await original<object>()), readSaldoBalanceReport: mocks.read }));
vi.mock("@/lib/api-error", async () => {
  const { NextResponse } = await import("next/server");
  return { apiError: async (key: string, status: number) => NextResponse.json({ error: key }, { status }) };
});
import { GET } from "../report/route";

const get = (query: string) => GET(new NextRequest(`https://test/api/saldo/report${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.manager.mockResolvedValue({ actor: { restaurantId: "r" }, userId: "u" });
  mocks.limited.mockResolvedValue(false);
  mocks.zone.mockResolvedValue({ data: { timezone: "America/Mexico_City" }, error: null });
  mocks.read.mockResolvedValue({ opening_cents: 0, closing_cents: 0, closing_paid_cents: 0, owed_now_cents: 0, days: [] });
});

it("downloads the signed-in restaurant's own month, uncached", async () => {
  const res = await get("?month=2026-01&restaurant=other");
  expect(res.status).toBe(200);
  expect(mocks.read).toHaveBeenCalledWith(expect.anything(), "r", new Date("2026-01-01T06:00:00Z"), new Date("2026-02-01T06:00:00Z"));
  expect(res.headers.get("content-disposition")).toBe('attachment; filename="saldo-2026-01.csv"');
  expect(res.headers.get("cache-control")).toBe("private, no-store");
});

it("refuses the wrong person, too many, and a month that is not one", async () => {
  mocks.manager.mockResolvedValueOnce(null);
  expect((await get("?month=2026-01")).status).toBe(403);
  mocks.limited.mockResolvedValueOnce(true);
  expect((await get("?month=2026-01")).status).toBe(429);
  expect((await get("")).status).toBe(400);
  expect(mocks.read).not.toHaveBeenCalled();
});

it("a failed read is an error, never an empty month", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.read.mockRejectedValueOnce(new Error("down"));
  expect((await get("?month=2026-01")).status).toBe(500);
  mocks.zone.mockResolvedValueOnce({ data: null, error: { message: "down" } });
  expect((await get("?month=2026-01")).status).toBe(500);
});
