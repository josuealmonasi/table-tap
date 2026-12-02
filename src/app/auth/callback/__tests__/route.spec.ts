import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { verifyOtp, exchangeCodeForSession, setSession, getClaims, inviteOtp, membership } = vi.hoisted(() => ({
  verifyOtp: vi.fn(async () => ({ data: { session: { access_token: "link-token" } }, error: null })),
  exchangeCodeForSession: vi.fn(async () => ({ data: { session: { access_token: "pkce-token" } }, error: null })),
  setSession: vi.fn(async () => ({ error: null })),
  getClaims: vi.fn(async () => ({ data: { claims: { sub: "user-a", session_id: "session-a" } } })),
  inviteOtp: vi.fn(),
  membership: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { verifyOtp, exchangeCodeForSession, setSession, getClaims } }),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { verifyOtp: inviteOtp } }) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const query = { select: () => query, eq: () => query, maybeSingle: membership };
      return query;
    },
  }),
}));

import { passwordResetBinding } from "@/lib/password-reset-binding";
import { GET, POST } from "../route";

const origin = "https://tabletap.shop";
const tokenHash = "fixture-token-hash";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture-reset-key");
});
afterEach(() => vi.unstubAllEnvs());

it.each(["signup", "invite", "recovery", "email_change", "email", "magiclink"])(
  "lets a person confirm a legacy %s link before spending its token",
  async type => {
    const query = new URLSearchParams({ token_hash: tokenHash, type, next: "/reset-password", lang: "en" });
    const response = await GET(new NextRequest(`${origin}/auth/callback?${query}`));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${origin}/auth/confirm?next=%2Freset-password&lang=en#token_hash=${tokenHash}&type=${type}`,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  },
);

it("exchanges a PKCE code with the existing GET flow", async () => {
  const response = await GET(new NextRequest(`${origin}/auth/callback?code=fixture-pkce-code`));

  expect(response.headers.get("location")).toBe(`${origin}/dashboard`);
  expect(exchangeCodeForSession).toHaveBeenCalledWith("fixture-pkce-code");
  expect(verifyOtp).not.toHaveBeenCalled();
});

it.each(["recovery", "invite"])("spends a %s email token and binds reset to its session", async type => {
  const response = await POST(new NextRequest(`${origin}/auth/callback`, {
    method: "POST",
    headers: { origin },
    body: new URLSearchParams({ token_hash: tokenHash, type, next: "/reset-password" }),
  }));

  const binding = passwordResetBinding({ sub: "user-a", session_id: "session-a" });
  expect(binding).toMatch(/^[a-f0-9]{64}$/);
  expect(response.headers.get("location")).toBe(`${origin}/reset-password#binding=${binding}`);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(verifyOtp).toHaveBeenCalledWith({ token_hash: tokenHash, type });
  expect(getClaims).toHaveBeenCalledExactlyOnceWith("link-token");
});

it("also binds a legacy PKCE reset using the session returned by code exchange", async () => {
  const response = await GET(new NextRequest(`${origin}/auth/callback?code=fixture-pkce-code&next=/reset-password`));
  expect(response.headers.get("location")).toMatch(/\/reset-password#binding=[a-f0-9]{64}$/);
  expect(getClaims).toHaveBeenCalledExactlyOnceWith("pkce-token");
});

it("does not verify a token posted from another site", async () => {
  const response = await POST(new NextRequest(`${origin}/auth/callback`, {
    method: "POST",
    headers: { "sec-fetch-site": "cross-site" },
    body: new URLSearchParams({ token_hash: tokenHash, type: "recovery" }),
  }));

  expect(response.headers.get("location")).toBe(`${origin}/login`);
  expect(verifyOtp).not.toHaveBeenCalled();
});

const reservedUser = "6b1f0c2e-0000-4000-8000-000000000001";
const inviteSession = { access_token: "fixture-access-token", refresh_token: "fixture-refresh-token" };
const activeMembership = { data: { restaurant_id: "restaurant" } };
const acceptInvite = () => POST(new NextRequest(`${origin}/auth/callback`, {
  method: "POST", headers: { origin },
  body: new URLSearchParams({ type: "staff_invite", token_hash: `${reservedUser}_${tokenHash}` }),
}));

it("saves a staff invite session for the reserved user with an active membership", async () => {
  membership.mockResolvedValue(activeMembership);
  inviteOtp.mockResolvedValue({ data: { user: { id: reservedUser }, session: inviteSession }, error: null });
  expect((await acceptInvite()).headers.get("location")).toBe(`${origin}/reset-password`);
  expect(inviteOtp).toHaveBeenCalledExactlyOnceWith({ type: "recovery", token_hash: tokenHash });
  expect(setSession).toHaveBeenCalledExactlyOnceWith(inviteSession);
});

it("refuses an invite when its reserved user no longer belongs to the team", async () => {
  membership.mockResolvedValue({ data: null });
  expect((await acceptInvite()).headers.get("location")).toBe(`${origin}/forgot-password?error=expired`);
  expect(inviteOtp).not.toHaveBeenCalled();
  expect(setSession).not.toHaveBeenCalled();
});

it("refuses a verified token for a different Auth user", async () => {
  membership.mockResolvedValue(activeMembership);
  inviteOtp.mockResolvedValue({ data: { user: { id: "replacement" }, session: inviteSession }, error: null });
  expect((await acceptInvite()).headers.get("location")).toBe(`${origin}/forgot-password?error=expired`);
  expect(setSession).not.toHaveBeenCalled();
});

it("refuses to save the session if the membership disappears during verification", async () => {
  membership.mockResolvedValueOnce(activeMembership).mockResolvedValueOnce({ data: null });
  inviteOtp.mockResolvedValue({ data: { user: { id: reservedUser }, session: inviteSession }, error: null });
  expect((await acceptInvite()).headers.get("location")).toBe(`${origin}/forgot-password?error=expired`);
  expect(membership).toHaveBeenCalledTimes(2);
  expect(setSession).not.toHaveBeenCalled();
});
