import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ manager: vi.fn(), limited: vi.fn(), find: vi.fn(), freeze: vi.fn(), ask: vi.fn(), decide: vi.fn(), face: vi.fn() }));
vi.mock("@/lib/api-guard", () => ({ actingManagerWithRestaurant: mocks.manager }));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: mocks.limited }));
vi.mock("@/lib/saldo/controls", () => ({ freezeAccount: mocks.freeze }));
vi.mock("@/lib/saldo/card-requests", () => ({ findLostAccount: mocks.find, requestCardChange: mocks.ask, decideCardRequest: mocks.decide, reissuedFace: mocks.face }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/api-error", async () => {
  const { NextResponse } = await import("next/server");
  return { apiError: async (key: string, status: number, _v?: unknown, extra?: object) => NextResponse.json({ error: key, ...extra }, { status }) };
});
import { POST as decide } from "../card/decide/route";
import { POST as find } from "../card/find/route";
import { POST as freeze } from "../card/freeze/route";
import { POST as ask } from "../card/request/route";

const ID = "11111111-1111-4111-8111-111111111111";
const KEY = "lost-key-0001";
const CODE = "0123456789ABCDEF0123456789ABCDEF";
const post = (route: typeof find, body: unknown) =>
  route(new NextRequest("https://test/api/saldo/card", { method: "POST", body: JSON.stringify(body) }));
const frozen = { accountId: ID, reason: " Reported lost ", key: KEY };
const wanted = { ...frozen, action: "reissue", fundingId: ID };
const answer = { requestId: ID, approve: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.manager.mockResolvedValue({ actor: { restaurantId: "r", email: "m@x" }, restaurant: {}, userId: "u" });
  mocks.limited.mockResolvedValue(false);
  mocks.find.mockResolvedValue({ accountId: ID });
  mocks.freeze.mockResolvedValue({ ok: true, data: { status: "frozen", replayed: false } });
  mocks.ask.mockResolvedValue({ ok: true, data: { id: ID, status: "pending", replayed: false } });
  mocks.decide.mockResolvedValue({ ok: true, data: { id: ID, action: "reissue", status: "approved", card_id: "c", code: CODE, replayed: false } });
  mocks.face.mockResolvedValue({ qrPayload: "https://test/rewards" });
});

it.each([["find", find, { proof: "folio", value: "12" }], ["freeze", freeze, frozen], ["request", ask, wanted], ["decide", decide, answer]])(
  "%s: owner and manager only, limited, and never cached", async (_name, route, body) => {
    mocks.manager.mockResolvedValueOnce(null);
    expect((await post(route, body)).status).toBe(403);
    mocks.limited.mockResolvedValueOnce(true);
    expect((await post(route, body)).status).toBe(429);
    expect(mocks.limited.mock.calls[0][3]).toBe("refuse");
    for (const call of [mocks.find, mocks.freeze, mocks.ask, mocks.decide]) expect(call).not.toHaveBeenCalled();
    const ok = await post(route, body);
    expect([ok.status, ok.headers.get("cache-control")]).toEqual([200, "private, no-store"]);
  });

it("looks up only by a receipt, a voucher or the card", async () => {
  for (const body of [{}, { proof: "name", value: "Ana" }, { proof: "folio", value: " " }, { proof: "folio", value: 12 }]) {
    expect((await post(find, body)).status).toBe(400);
  }
  expect(mocks.find).not.toHaveBeenCalled();
  mocks.find.mockResolvedValueOnce(null);
  expect((await post(find, { proof: "terminal", value: " AB-1 " })).status).toBe(404);
  expect(mocks.find).toHaveBeenCalledWith({}, "r", "terminal", "AB-1");
});

it("freezes and asks as the signed-in person, whoever the body names", async () => {
  await post(freeze, { ...frozen, actorId: "someone" });
  expect(mocks.freeze).toHaveBeenCalledWith({}, "r", ID, "u", "Reported lost", KEY);
  await post(ask, { ...wanted, actorId: "someone" });
  expect(mocks.ask).toHaveBeenCalledWith({}, "r", "u", { accountId: ID, action: "reissue", fundingId: ID, reason: "Reported lost" }, KEY);
});

it("refuses what it cannot read before asking the database", async () => {
  expect(await (await post(ask, { ...wanted, action: "delete" })).json()).toMatchObject({ refusal: "card_request" });
  expect(await (await post(ask, { ...wanted, fundingId: "x" })).json()).toMatchObject({ refusal: "evidence" });
  expect(await (await post(ask, { ...wanted, reason: " a " })).json()).toMatchObject({ refusal: "reason" });
  expect(await (await post(freeze, { ...frozen, key: "x" })).json()).toMatchObject({ refusal: "client_key" });
  expect(await (await post(decide, { ...answer, approve: "yes" })).json()).toMatchObject({ refusal: "card_request" });
  for (const call of [mocks.freeze, mocks.ask, mocks.decide]) expect(call).not.toHaveBeenCalled();
});

it("answers the new card, and can be asked again when the picture failed, without logging the code", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.face.mockRejectedValueOnce(new Error(`no card ${CODE}`));
  const failed = await post(decide, answer);
  expect([failed.status, (await failed.json()).error]).toEqual([500, "apiErr.saldoCardAgain"]);
  expect(JSON.stringify(log.mock.calls)).not.toContain(CODE);
  expect(await (await post(decide, answer)).json()).toMatchObject({ status: "approved", face: { qrPayload: "https://test/rewards" }, qr: { size: expect.any(Number) } });
  log.mockRestore();
});

it("says why the second person was refused", async () => {
  mocks.decide.mockResolvedValueOnce({ ok: false, refusal: "same_approver" });
  const res = await post(decide, answer);
  expect([res.status, await res.json()]).toEqual([409, { error: "apiErr.saldoCardSamePerson", refusal: "same_approver" }]);
});
