import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";

/**
 * ADMIN_MFA_REQUIRED: the switch that stops an unenrolled platform admin from
 * using the password alone.
 *
 * Off (the default), an admin who never enrolled a factor keeps full access,
 * exactly as before. On, that admin is held like a session that has not
 * entered its code: admin APIs answer 403 with a message saying why, admin
 * pages send it to /dashboard/admin/mfa — and that page must still open, in
 * enrol mode, or nobody could ever enrol. A verified (aal2) admin is never
 * affected.
 */

vi.mock("react", async original => ({ ...(await original<typeof import("react")>()), cache: <T>(fn: T) => fn }));

const auth = { enrolled: false, aal: "aal1" };
const ADMIN = { id: "u1", email: "admin@example.com" };
const sessionToken = () => `h.${Buffer.from(JSON.stringify({ aal: auth.aal })).toString("base64url")}.s`;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: { user: { ...ADMIN, factors: auth.enrolled ? [{ status: "verified", factor_type: "totp" }] : [] } },
        error: null,
      }),
      getSession: async () => ({ data: { session: { access_token: sessionToken() } }, error: null }),
    },
  }),
}));

const adminRow = { data: { user_id: ADMIN.id, email: ADMIN.email } as unknown, error: null };
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const query = { select: () => query, eq: () => query, maybeSingle: async () => adminRow };
    return { from: () => query };
  },
}));

vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => locale }));
let locale: "es" | "en" = "en";

vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error("notFound"); },
}));
vi.mock("@/components/dashboard/admin/AdminMfa.react-component", () => ({ default: () => null }));

const { adminMfaRequired, getPlatformAdmin, pendingPlatformAdmin } = await import("@/lib/admin");
const { adminForbidden } = await import("@/lib/admin-refusal");
const { default: AdminMfaPage } = await import("@/app/dashboard/admin/mfa/page");
const { default: AdminPage } = await import("@/app/dashboard/admin/page");

const ADMIN_ID = { userId: ADMIN.id, email: ADMIN.email };

beforeEach(() => {
  Object.assign(auth, { enrolled: false, aal: "aal1" });
  adminRow.data = { user_id: ADMIN.id, email: ADMIN.email };
  locale = "en";
  // The pages are compiled with the classic JSX transform here.
  vi.stubGlobal("React", React);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("with the switch off (the default)", () => {
  beforeEach(() => { vi.stubEnv("ADMIN_MFA_REQUIRED", ""); });

  it("reads off unless the value is exactly 1", () => {
    expect(adminMfaRequired()).toBe(false);
    vi.stubEnv("ADMIN_MFA_REQUIRED", "true");
    expect(adminMfaRequired()).toBe(false);
  });

  it("an unenrolled admin keeps full access with the password alone, as before", async () => {
    await expect(getPlatformAdmin()).resolves.toEqual(ADMIN_ID);
    await expect(pendingPlatformAdmin()).resolves.toBe(false);
  });

  it("an enrolled admin without the code is still held at the code", async () => {
    auth.enrolled = true;
    await expect(getPlatformAdmin()).resolves.toBeNull();
    await expect(pendingPlatformAdmin()).resolves.toBe(true);
    const res = await adminForbidden();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/two-step verification/);
  });

  it("the enrol page still offers enrolment to an unenrolled admin", async () => {
    const page = await AdminMfaPage();
    expect(page.props).toEqual({ mode: "enroll" });
  });
});

describe("with ADMIN_MFA_REQUIRED=1", () => {
  beforeEach(() => { vi.stubEnv("ADMIN_MFA_REQUIRED", "1"); });

  it("an unenrolled admin is not an admin, and is held at the two-step page", async () => {
    expect(adminMfaRequired()).toBe(true);
    await expect(getPlatformAdmin()).resolves.toBeNull();
    await expect(pendingPlatformAdmin()).resolves.toBe(true);
  });

  it("admin APIs refuse with 403 and say why, in both languages", async () => {
    let res = await adminForbidden();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/needs two-step verification.*\/dashboard\/admin\/mfa/);
    locale = "es";
    res = await adminForbidden();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/necesita la verificación en dos pasos.*\/dashboard\/admin\/mfa/);
  });

  it("the console sends the unenrolled admin to the enrol page", async () => {
    await expect(AdminPage()).rejects.toThrow("redirect:/dashboard/admin/mfa");
  });

  it("the enrol page stays reachable, in enrol mode, or nobody could ever enrol", async () => {
    const page = await AdminMfaPage();
    expect(page.props).toEqual({ mode: "enroll" });
  });

  it("an enrolled admin without the code is asked for it", async () => {
    auth.enrolled = true;
    await expect(getPlatformAdmin()).resolves.toBeNull();
    const page = await AdminMfaPage();
    expect(page.props).toEqual({ mode: "verify" });
  });

  it("a verified aal2 admin is unaffected", async () => {
    Object.assign(auth, { enrolled: true, aal: "aal2" });
    await expect(getPlatformAdmin()).resolves.toEqual(ADMIN_ID);
    await expect(pendingPlatformAdmin()).resolves.toBe(false);
    await expect(AdminMfaPage()).rejects.toThrow("redirect:/dashboard/admin");
  });

  it("someone who is not an admin gets the plain refusal, which names no two-step", async () => {
    adminRow.data = null;
    await expect(pendingPlatformAdmin()).resolves.toBe(false);
    const res = await adminForbidden();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Forbidden");
    await expect(AdminMfaPage()).rejects.toThrow("redirect:/dashboard");
  });
});
