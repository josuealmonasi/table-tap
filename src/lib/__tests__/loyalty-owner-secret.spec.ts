import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { codeDigest } from "@/lib/loyalty/credential";
import type { Role } from "@/lib/membership";
import { POST as createCard } from "@/app/api/loyalty/card/route";
import { POST, PATCH, DELETE } from "@/app/api/rewards/route";
import { DELETE as managerDelete } from "@/app/api/loyalty/lookup/route";

const db = vi.hoisted(() => ({
  insert: vi.fn(), update: vi.fn(), delete: vi.fn(), rpc: vi.fn(), getMember: vi.fn(), sendConfirmation: vi.fn(),
  select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), single: vi.fn(), order: vi.fn(), limit: vi.fn(), rateLimited: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => db, rpc: db.rpc }) }));
vi.mock("@/lib/membership", async original => ({ ...await original<typeof import("@/lib/membership")>(), getMember: db.getMember }));
vi.mock("@/lib/plan-server", () => ({ getPlan: async () => null }));
vi.mock("@/lib/plan-guard", () => ({ frozenBlocks: async () => null, planBlocks: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ PHONES_PER_ADDRESS: 20, clientKey: () => "ip", isRateLimited: db.rateLimited }));
vi.mock("@/lib/table-membership", () => ({}));
vi.mock("@/lib/loyalty/card-email-confirmation", () => ({ sendCardEmailConfirmation: db.sendConfirmation }));
vi.mock("@/lib/loyalty/pass", () => ({ readVisitPass: () => ({ place: "counter" }), placeLimit: () => ({}), PASS_SECONDS: 1 }));
const steps = [{ visits: 8, reward: "Coffee" }];
vi.mock("@/lib/loyalty/server", () => ({
  CARD_COLUMNS: "id, goal, steps, round_no",
  loyaltyOn: async () => true,
  programOf: async () => ({ goal: 8, steps }),
  cardState: async () => ({ progress: 0, done: [], ladder: steps }),
}));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));

const code = "K7QM3XW9K7P2";
const secret = "A".repeat(43);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const ownerKey = (code: string) => hash(`loyalty-owner-cookie|${code}`);
const cookieName = `tt-loyalty-owner-${ownerKey(code)}`;
const stableKey = hash("loyalty-owner-card|card");
const stableOwner = `tt-loyalty-owner-${stableKey}`;
const stableEmail = `tt-loyalty-email-owner-${stableKey}`;
const restaurant = "10000000-0000-4000-8000-000000000001";
const rewards = (method: string, cookie?: string) => new NextRequest("https://test/api/rewards", {
  method, headers: cookie ? { cookie } : {}, body: JSON.stringify({ code }),
});

beforeEach(() => {
  vi.resetAllMocks();
  db.update.mockReturnValue(db);
  db.delete.mockReturnValue(db);
  db.select.mockReturnValue(db);
  db.eq.mockReturnValue(db);
  db.order.mockReturnValue(db);
  db.limit.mockReturnValue(db);
  db.maybeSingle.mockResolvedValue({ data: { id: "card", owner_secret_hash: hash(secret) }, error: null });
  db.getMember.mockResolvedValue({ membership: null });
  db.rateLimited.mockResolvedValue(false);
  db.rpc.mockResolvedValue({ data: true, error: null });
});

it.each([POST, PATCH, DELETE])("refuses a credential supplied only in the API URL ($name)", async handler => {
  const response = await handler(new NextRequest(`https://test/api/rewards?c=${code}`, { method: handler.name }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "Reload this page to use your loyalty card." });
  expect(db.select).not.toHaveBeenCalled();
  expect(db.delete).not.toHaveBeenCalled();
});

it("requires the limiter to count before reading a card", async () => {
  db.rateLimited.mockResolvedValue(true);
  expect((await POST(rewards("POST"))).status).toBe(429);
  expect(db.rateLimited).toHaveBeenCalledWith("rewards-read:ip", 120, 60, "refuse");
  expect(db.select).not.toHaveBeenCalled();
});

it("shows whether this browser can delete the card without exposing its key or hash", async () => {
  db.maybeSingle.mockResolvedValue({ data: {
    id: "card", restaurant_id: restaurant, created_at: "2026-11-24", owner_secret_hash: hash(secret),
  }, error: null });
  db.single.mockResolvedValue({ data: { name: "Cafe" }, error: null });
  const owner = await POST(rewards("POST", `${cookieName}=${secret}`));
  const guest = await POST(rewards("POST"));
  const body = await owner.json();
  expect(body.canDelete).toBe(true);
  expect(owner.cookies.get(stableEmail)).toMatchObject({ value: secret, path: "/api/loyalty/card-email", httpOnly: true, sameSite: "strict" });
  expect(guest.cookies.get(stableEmail)).toBeUndefined();
  expect(JSON.stringify(body)).not.toContain(secret);
  expect(JSON.stringify(body)).not.toContain(hash(secret));
  expect((await guest.json()).canDelete).toBe(false);
});

it("creates a different random HttpOnly deletion key for each card and stores just its SHA-256", async () => {
  db.maybeSingle.mockResolvedValue({ data: { name: "Cafe" }, error: null });
  db.rpc.mockImplementation(async name => ({ data: name === "loyalty_issue_card" ? { id: "card", code } : true, error: null }));
  const keys = [];
  for (let card = 0; card < 2; card++) {
    const response = await createCard(new NextRequest("https://test/api/loyalty/card", {
      method: "POST", body: JSON.stringify({ restaurantId: restaurant }),
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    const cookie = response.cookies.get(stableOwner);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/api/rewards" });
    expect(response.cookies.get(stableEmail)).toMatchObject({
      value: cookie?.value, httpOnly: true, sameSite: "strict", path: "/api/loyalty/card-email",
    });
    expect(cookie?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const key = cookie!.value;
    expect(db.rpc).toHaveBeenLastCalledWith("loyalty_issue_card", {
      p_restaurant: restaurant, p_goal: 8, p_steps: steps, p_owner_hash: hash(key),
    });
    expect(response.cookies.get(`tt-loyalty-device-${restaurant}`)).toMatchObject({ httpOnly: true });
    expect(JSON.stringify(db.rpc.mock.calls)).not.toContain(body.code);
    expect(JSON.stringify(body)).not.toContain(key);
    expect(JSON.stringify(body)).not.toContain(hash(key));
    keys.push(key);
  }
  expect(keys[0]).not.toBe(keys[1]);
});

it("uses the new card's owner secret to stage an optional email and sends its confirmation", async () => {
  db.maybeSingle.mockResolvedValue({ data: { name: "Cafe" }, error: null });
  db.rpc.mockImplementation(async name => ({ data: name === "loyalty_issue_card" ? { id: "card", code } : true, error: null }));
  db.rpc.mockImplementation(async name => ({ data: name === "loyalty_issue_card" ? { id: "card", code } : "submitted", error: null }));
  const response = await createCard(new NextRequest("https://test/api/loyalty/card", {
    method: "POST", body: JSON.stringify({ restaurantId: restaurant, email: "owner@example.invalid", consent: true }),
  }));
  const body = await response.json();
  const cookie = response.cookies.get(stableOwner)!;
  const token = db.sendConfirmation.mock.calls[0][2] as string;
  expect(body.email).toBe("submitted");
  expect(db.rpc).toHaveBeenCalledWith("set_card_email_by_card", expect.objectContaining({
    p_restaurant: restaurant, p_card: "card", p_email: "owner@example.invalid",
    p_owner_hash: hash(cookie.value), p_actor: null, p_token_hash: hash(token),
  }));
  expect(db.sendConfirmation).toHaveBeenCalledWith(expect.any(NextRequest), "owner@example.invalid", token);
  expect(JSON.stringify(body)).not.toContain(token);
});

it.each([cookieName, `tt-loyalty-owner-${code}`])("renews or migrates the owner cookie on a save (%s)", async name => {
  const response = await PATCH(rewards("PATCH", `${name}=${secret}`));
  expect(response.status).toBe(200);
  expect(response.cookies.get(stableOwner)).toMatchObject({ value: secret, httpOnly: true, maxAge: 365 * 86400 });
  if (name !== cookieName) {
    expect(response.cookies.get(name)).toMatchObject({ value: "", maxAge: 0, path: "/api/rewards" });
    expect(response.cookies.get(`tt-loyalty-email-owner-${code}`)).toMatchObject({ value: "", maxAge: 0, path: "/api/loyalty/card-email" });
  }
  expect(db.rpc).toHaveBeenCalledWith("loyalty_owner_write_by_card", { p_card: "card", p_owner_hash: hash(secret), p_remove: false });
  expect(await response.json()).toEqual({ ok: true, saved: true });
});

// Codex bl40 #7: a copied code must not clear the owner's "save it again"
// prompt, nor be granted the key.
it.each([
  [hash(secret), `${cookieName}=${"B".repeat(43)}`], [null, `${cookieName}=${"B".repeat(43)}`], [hash(secret), undefined],
])("a save by another phone records nothing and grants nothing (hash %s)", async (owner_secret_hash, cookie) => {
  db.maybeSingle.mockResolvedValue({ data: { owner_secret_hash }, error: null });
  const response = await PATCH(rewards("PATCH", cookie));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, saved: false });
  expect(response.cookies.get(cookieName)).toBeUndefined();
  expect(db.update).not.toHaveBeenCalled();
});

it("shows the masked ticket address only to the phone holding the card's key", async () => {
  db.maybeSingle.mockResolvedValue({ data: {
    id: "card", restaurant_id: restaurant, created_at: "2026-11-24", owner_secret_hash: hash(secret),
    email: "ana@example.invalid", ladder_at: "2026-11-24", saved_at: "2026-11-24",
  }, error: null });
  db.single.mockResolvedValue({ data: { name: "Cafe" }, error: null });
  const owner = await (await POST(rewards("POST", `${cookieName}=${secret}`))).json();
  const guest = await (await POST(rewards("POST"))).json();
  expect(owner.email).toBe("a***@example.invalid");
  expect(guest.email).toBeNull();
  expect(JSON.stringify(guest)).not.toContain("example.invalid");
  expect(guest.standing).toEqual(owner.standing);
});

it("checks the code and cookie hash in the same delete and clears the cookie on success", async () => {
  const response = await DELETE(rewards("DELETE", `${cookieName}=${secret}`));
  expect(response.status).toBe(200);
  expect(db.eq.mock.calls).toEqual([["credential_digest", codeDigest(code)]]);
  expect(db.rpc).toHaveBeenCalledWith("loyalty_owner_write_by_card", { p_card: "card", p_owner_hash: hash(secret), p_remove: true });
  expect(response.cookies.get(stableOwner)).toMatchObject({ value: "", maxAge: 0, path: "/api/rewards" });
  expect(response.cookies.get(stableEmail)).toMatchObject({ value: "", maxAge: 0, path: "/api/loyalty/card-email" });
});

it.each([undefined, `tt-loyalty-owner-000000000000=${secret}`])("a code without its own cookie cannot delete a card", async cookie => {
  const response = await DELETE(rewards("DELETE", cookie));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "Ask the restaurant to delete this card for you." });
  expect(db.delete).not.toHaveBeenCalled();
});

it.each([hash(secret), null])("refuses deletion when the cookie has no matching hash (hash %s)", async owner_secret_hash => {
  db.maybeSingle.mockResolvedValue({ data: { id: "card", owner_secret_hash }, error: null });
  const wrongSecret = "B".repeat(43);
  const response = await DELETE(rewards("DELETE", `${cookieName}=${wrongSecret}`));
  expect(db.rpc).not.toHaveBeenCalled();
  expect(response.status).toBe(403);
  expect(response.cookies.get(cookieName)).toBeUndefined();
});

it("returns 404 for a card that no longer exists", async () => {
  db.maybeSingle.mockResolvedValue({ data: null, error: null });
  expect((await DELETE(rewards("DELETE"))).status).toBe(404);
});

const lookup = () => new NextRequest("https://test/api/loyalty/lookup", { method: "DELETE", body: JSON.stringify({ code }) });
function signIn(role: Role, restaurantId = restaurant): void {
  db.getMember.mockResolvedValue({ user: { email: "staff@example.invalid" }, membership: { role, restaurant: { id: restaurantId } } });
}

it.each([null, "waiter", "cashier", "kitchen"] as const)("forbids staff deletion by %s", async role => {
  if (role) signIn(role);
  expect((await managerDelete(lookup())).status).toBe(403);
  expect(db.rpc).not.toHaveBeenCalled();
});

it.each(["owner", "manager"] as const)("allows %s to delete and audit a card in their own restaurant", async role => {
  signIn(role);
  db.rpc.mockResolvedValue({ data: true, error: null });
  const response = await managerDelete(lookup());
  expect(response.status).toBe(200);
  expect(db.rpc).toHaveBeenCalledWith("loyalty_delete_card_by_card", {
    p_restaurant: restaurant, p_card: "card", p_actor: "staff@example.invalid",
  });
});

it("scopes the audited deletion to the signed-in manager's restaurant", async () => {
  const other = "20000000-0000-4000-8000-000000000002";
  signIn("manager", other);
  db.rpc.mockResolvedValue({ data: false, error: null });
  expect((await managerDelete(lookup())).status).toBe(404);
  expect(db.rpc).toHaveBeenCalledWith("loyalty_delete_card_by_card", {
    p_restaurant: other, p_card: "card", p_actor: "staff@example.invalid",
  });
});

it("keeps valid owner writes available after a Wi-Fi lookup budget is used up", async () => {
  db.rateLimited.mockImplementation(async bucket => bucket === "rewards-read:ip");
  expect((await POST(rewards("POST"))).status).toBe(429);
  expect((await PATCH(rewards("PATCH", `${stableOwner}=${secret}`))).status).toBe(200);
  expect(db.rateLimited.mock.calls.map(([bucket]) => bucket)).toEqual([
    "rewards-read:ip", "rewards-write:ip", "rewards-owner:card",
  ]);
});

it("scopes a refreshed view to the original digest so it cannot disclose a reissued code", async () => {
  const id = "20000000-0000-4000-8000-000000000001";
  const row = { id, code, restaurant_id: restaurant, created_at: "2026-11-24", owner_secret_hash: hash(secret) };
  db.maybeSingle.mockResolvedValueOnce({ data: row, error: null });
  db.single.mockResolvedValue({ data: { name: "Cafe" }, error: null });
  const first = await POST(rewards("POST"));
  const { view } = await first.json();
  const viewCookie = first.cookies.get(`tt-loyalty-view-${view}`)!;
  const refresh = (cookie?: string) => new NextRequest("https://test/api/rewards", {
    method: "POST", headers: cookie ? { cookie } : {}, body: JSON.stringify({ view }),
  });
  expect((await POST(refresh())).status).toBe(404);
  db.eq.mockClear();
  db.maybeSingle.mockResolvedValueOnce({ data: row, error: null });
  const cookie = `${viewCookie.name}=${viewCookie.value}`;
  expect((await POST(refresh(cookie))).status).toBe(200);
  expect(db.eq.mock.calls.slice(0, 2)).toEqual([["id", id], ["credential_digest", codeDigest(code)]]);
  db.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
  expect((await POST(refresh(cookie))).status).toBe(404);
});
