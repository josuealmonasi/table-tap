import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { splitTipPrincipal } from "@/lib/tip-base";
import { hashOwnerSecret } from "@/lib/loyalty/owner-secret";
const ownerSecret = "A".repeat(43);
const f = vi.hoisted(() => ({ taken: false, email: null as string | null }));
vi.mock("@/lib/api-guard", () => ({ actingFrontOfHouse: async () => null }));
vi.mock("@/lib/api-error", () => ({ apiError: async (error: string, status: number) => Response.json({ error }, { status }) }));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "ip", isRoomLimited: async () => false, isRateLimited: async () => false }));
vi.mock("@/lib/loyalty/card-email", async original => ({ ...await original<typeof import("@/lib/loyalty/card-email")>(),
  setCardEmailById: async () => {
    f.email = "ana@example.invalid";
    return { outcome: "saved", email: f.email };
  },
}));
vi.mock("@/lib/loyalty/server", () => ({ CARD_COLUMNS: "id,code", cardState: async () => ({ ladder: [] }) }));
vi.mock("@/lib/loyalty/face", () => ({ cardFace: () => ({ qrPayload: "url", standing: {} }) }));
vi.mock("@/lib/loyalty/qr-grid", () => ({ qrGrid: () => [] }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (table: string) => {
  const answer = () => ({ data: table === "loyalty_cards" ? {
    id: "own-card", restaurant_id: "r1", created_at: "2026-01-01", email: f.email, owner_secret_hash: hashOwnerSecret(ownerSecret),
  }
    : table === "restaurants" ? { name: "Cafe" } : table === "loyalty_redemptions" ? [] : null, error: null });
  const q = { select: () => q, eq: () => q, order: () => q, limit: () => q,
    maybeSingle: async () => answer(), single: async () => answer(),
    then: (done: (v: unknown) => unknown) => Promise.resolve(answer()).then(done) };
  return q;
} }) }));
import { POST } from "@/app/api/loyalty/card-email/route";
import { POST as readRewards } from "@/app/api/rewards/route";
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-server-key");
  f.taken = false;
  f.email = null;
});
afterEach(() => vi.unstubAllEnvs());
// Every card saves independently, so the later read cannot disclose another card.
it("N12: subsequent rewards reads must not reveal whether the submitted address is taken", async () => {
  const answers = [];
  for (const taken of [false, true]) {
    f.taken = taken; f.email = null;
    const response = await POST(new NextRequest("https://test/api/loyalty/card-email", {
      method: "POST", headers: { cookie: `tt-loyalty-email-owner-K7QM3XW9K7P2=${ownerSecret}` }, body: JSON.stringify({
      code: "K7QM-3XW9-K7P2", email: "ana@example.invalid", consent: true,
    }) }));
    expect(response.status).toBe(200);
    answers.push((await (await readRewards(new NextRequest("https://test/api/rewards", {
      method: "POST", body: JSON.stringify({ code: "K7QM3XW9K7P2" }),
      headers: { cookie: `tt-loyalty-owner-K7QM3XW9K7P2=${ownerSecret}` } }))).json()).email);
  }
  expect(answers[1]).toEqual(answers[0]);
});
// N14: gross amount includes earlier tips; today's tips can include later ones.
// The owner's fallback is exact tips when the frozen principal is unavailable.
it("N14: old gross splits expose no inferred percentage principal", () => {
  const split = { food_principal: null, amount: 120 };
  for (const orders of [[{ total: 120, tip: 20 }], [{ total: 125, tip: 25, collected: 65, collected_tip: 15 }]]) {
    expect(splitTipPrincipal(split, orders)).toBeNull();
  }
});
