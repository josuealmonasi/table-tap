import * as React from "react";
import { afterAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { messagesFor, translate } from "@/lib/i18n";

/** The console's banner says whether ADMIN_MFA_REQUIRED is on, in both languages. */

const state = vi.hoisted(() => ({ locale: "es" as "es" | "en" }));
vi.stubGlobal("React", React);
afterAll(() => vi.unstubAllGlobals());
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string) => translate(messagesFor(state.locale), key),
}));

const { default: AdminMfaPolicy } = await import("../AdminMfaPolicy.react-component");

describe.each([
  ["es", "Dos pasos: obligatorio", "Dos pasos: opcional"],
  ["en", "Two-step: required", "Two-step: optional"],
] as const)("in %s", (locale, required, optional) => {
  it("names the switch's state", () => {
    state.locale = locale;
    const on = renderToStaticMarkup(<AdminMfaPolicy required />);
    expect(on).toContain(required);
    expect(on).toContain('data-admin-mfa="required"');
    const off = renderToStaticMarkup(<AdminMfaPolicy required={false} />);
    expect(off).toContain(optional);
    expect(off).toContain('data-admin-mfa="optional"');
  });
});
