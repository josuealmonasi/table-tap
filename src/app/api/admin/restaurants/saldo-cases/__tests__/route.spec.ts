import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), resolve: vi.fn(), retry: vi.fn() }));
vi.mock("@/lib/admin-audit", () => ({ auditedAdminAction: (_action: string, handler: (req: NextRequest, audit: object) => Promise<Response>) =>
  async (req: NextRequest) => handler(req, { body: await req.json() }) }));
vi.mock("@/lib/admin", () => ({ getPlatformAdmin: mocks.admin }));
vi.mock("@/lib/admin-refusal", () => ({ adminForbidden: async () => new Response(null, { status: 403 }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/saldo/stuck-cases", () => ({ resolveDispute: mocks.resolve, retryCharge: mocks.retry }));
vi.mock("@/lib/api-error", async () => {
  const { NextResponse } = await import("next/server");
  return { apiError: async (key: string, status: number) => NextResponse.json({ error: key }, { status }) };
});
import { PATCH } from "../route";

const R = "11111111-1111-4111-8111-111111111111", C = "22222222-2222-4222-8222-222222222222";
const take = { id: R, caseId: C, action: "taken", evidence: "seen", note: "Kept by the bank" };
const send = async (body: object) => {
  const res = await PATCH(new NextRequest("https://test/api", { method: "PATCH", body: JSON.stringify(body) }));
  return [res.status, (await res.json().catch(() => null))?.error ?? null];
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.admin.mockResolvedValue({ userId: "admin", email: "a@x" });
  mocks.resolve.mockResolvedValue({ ok: true, data: { status: "applied", replayed: false } });
  mocks.retry.mockResolvedValue({ ok: true, data: true });
});

it("settles with the facts the admin saw and their reason, and retries a charge", async () => {
  expect(await send(take)).toEqual([200, null]);
  expect(mocks.resolve).toHaveBeenCalledWith({}, R, C, "taken", "seen", "Kept by the bank", "admin");
  expect(await send({ id: R, caseId: C, action: "retry" })).toEqual([200, null]);
  expect(mocks.retry).toHaveBeenCalledWith({}, R, C);
});

it("refuses anyone else, and a request that is not whole, before touching the books", async () => {
  mocks.admin.mockResolvedValueOnce(null);
  expect((await send(take))[0]).toBe(403);
  for (const wrong of [{ id: "x" }, { caseId: null }, { action: "forget" }, { evidence: undefined }, { note: 7 }]) {
    expect((await send({ ...take, ...wrong }))[0]).toBe(400);
  }
  expect(mocks.resolve).not.toHaveBeenCalled();
});

it("says why the database said no", async () => {
  for (const [refusal, status, key] of [["note", 400, "apiErr.saldoCaseNote"], ["evidence_moved", 409, "apiErr.saldoCaseMoved"],
    ["not_in_review", 409, "apiErr.saldoCaseGone"], ["clawback", 409, "apiErr.saldoCaseGone"]] as const) {
    mocks.resolve.mockResolvedValueOnce({ ok: false, refusal });
    expect(await send(take)).toEqual([status, key]);
  }
  mocks.retry.mockResolvedValueOnce({ ok: true, data: false });
  expect(await send({ ...take, action: "retry" })).toEqual([409, "apiErr.saldoCaseGone"]);
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.resolve.mockResolvedValueOnce({ ok: false, refusal: null, error: "down" });
  expect((await send(take))[0]).toBe(500);
});
