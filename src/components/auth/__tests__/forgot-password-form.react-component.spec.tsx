import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { event, field, nodes, resetHooks, state } from "@/lib/__tests__/s23-test-helpers";

const mocks = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof React>(),
  ...await import("@/lib/__tests__/s23-test-helpers").then(h => ({ useState: h.useState, useRef: h.useRef })),
  useCallback: (fn: unknown) => fn, useEffect: () => {}, useMemo: (fn: () => unknown) => fn(),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "es" }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { resetPasswordForEmail: mocks.auth } }) }));
import ForgotPasswordForm from "@/components/auth/ForgotPasswordForm.react-component";

beforeEach(() => {
  vi.stubGlobal("React", React);
  state.values = []; state.refs = []; resetHooks();
  vi.clearAllMocks();
  vi.stubGlobal("window", { location: { origin: "http://test" } });
  vi.stubGlobal("fetch", vi.fn());
});

it("the recovery form asks the server, which answers every address alike", async () => {
  // Supabase rate-limits recovery per existing address, so asking it from the
  // browser told a script which emails had accounts. The form now asks
  // /api/password-reset, whose 200 is the same for every address.
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ ok: true })));
  field(ForgotPasswordForm(), "type", "email").onChange({ target: { value: " owner@example.com " } });
  resetHooks(); await field(ForgotPasswordForm(), "tag", "form").onSubmit(event);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/password-reset", expect.objectContaining({
    method: "POST", body: JSON.stringify({ email: "owner@example.com" }),
  }));
  expect(mocks.auth).not.toHaveBeenCalled();
  resetHooks(); const form = ForgotPasswordForm();
  expect(nodes(form).some(p => p.tag === "form")).toBe(false);
  expect(nodes(form).some(p => p.children === "auth.checkEmail")).toBe(true);
});

it("a recovery request that got no answer says the service is unavailable", async () => {
  // No answer at all says nothing about the address, so it is safe to say.
  vi.mocked(fetch).mockRejectedValue(new Error("network down"));
  await field(ForgotPasswordForm(), "tag", "form").onSubmit(event);
  resetHooks(); const form = ForgotPasswordForm();
  expect(nodes(form).some(p => p.tag === "form")).toBe(true);
  expect(nodes(form).some(p => p.children === "auth.unavailable")).toBe(true);
});

it("a refusal that does not depend on the address keeps the form and shows its words", async () => {
  // The route's only non-200 answers are a malformed address and the per-IP
  // limit; neither depends on whether an account exists.
  for (const status of [400, 429]) {
    state.values = []; state.refs = []; resetHooks();
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: `refused ${status}` }), { status }));
    await field(ForgotPasswordForm(), "tag", "form").onSubmit(event); resetHooks();
    expect(nodes(ForgotPasswordForm()).some(p => p.children === `refused ${status}`)).toBe(true);
  }
});
