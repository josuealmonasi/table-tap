// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";
import type { SupportRecords as Records } from "@/lib/support-records-read";
const state = vi.hoisted(() => ({ locale: "es" as "en" | "es" }));
vi.mock("@/lib/i18n/context", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => translate(messagesFor(state.locale), key, vars),
  useLocale: () => ({ locale: state.locale }),
}));
import SupportRecords from "../SupportRecords";

let host: HTMLDivElement, root: Root;
const records: Records = {
  orders: [{ id: "11111111-1111-4111-8111-111111111111", created_at: "2026-12-04T18:00:00Z", table_label: "4", status: "completed",
    total: 250, currency: "MXN", paid: true, written_off: false }],
  payments: [{ id: "p1", created_at: "2026-12-04T18:05:00Z", order_id: null, amount: 250, method: "cash" }],
  refunds: [{ id: "r1", created_at: "2026-12-04T18:10:00Z", source: "stripe", amount: 40, currency: "MXN", status: "succeeded" }],
  disputes: [{ id: "d1", provider_created_at: "2026-12-03T10:00:00Z", order_id: null, amount_minor: 12345, currency: "MXN", status: "needs_response" }],
  activity: [],
};
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it.each(["es", "en"] as const)("lists every record kind read-only, with no control to change any (%s)", async locale => {
  state.locale = locale;
  await act(async () => root.render(<SupportRecords records={records} currency="MXN" />));
  const t = (key: string) => translate(messagesFor(locale), key);
  for (const key of ["orders", "payments", "refunds", "disputes"]) {
    expect(host.querySelector(`[data-support-records="${key}"]`)?.textContent).toContain(t(`support.records.${key}`));
  }
  expect(host.textContent).toContain(t("support.records.paid"));
  expect(host.textContent).toContain(t("support.records.cash"));
  expect(host.textContent).toContain(t("support.records.refundStatus.succeeded"));
  expect(host.textContent).toContain(t("disputes.needs_response"));
  expect(host.textContent).toMatch(/123\.45/);
  // The activity is empty, and says so rather than showing a blank section.
  expect(host.querySelector('[data-support-section="activity"]')?.textContent).toContain(t("support.records.none"));
  expect(host.querySelectorAll("button, input, a")).toHaveLength(0);
});
