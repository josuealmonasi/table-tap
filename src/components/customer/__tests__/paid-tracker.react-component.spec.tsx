import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, expect, it, vi } from "vitest";
import TrackerBody from "../TrackerBody.react-component";
import { payStateOf } from "../TrackerPayState.react-component";
import type { TrackedOrder } from "@/lib/order-tracking";
vi.stubGlobal("React", React);
afterAll(() => vi.unstubAllGlobals());
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, params?: { time?: string }) => params?.time ? `${key} ${params.time}` : key,
  useLocale: () => ({ locale: "en" }) }));

// 2026-12-01: after paying online the tracker still said "Muestra este código
// para pagar" with a payment QR and "Total a pagar".
const render = (extra: object, onTicket?: () => void) => renderToStaticMarkup(<TrackerBody order={{ id: "o", status: "received",
  items: [], currency: "MXN", total: 115.5, ...extra } as unknown as TrackedOrder} onBack={vi.fn()} onTicket={onTicket} />);
const PAY = ["tracker.showToPay", "/api/order-qr", "tracker.totalDue"];

it("a paid order says paid, totals as paid, offers the ticket, and has no pay QR", () => {
  const html = render({ paid: true }, vi.fn());
  for (const text of ["tracker.paid", "tracker.totalPaid", "tracker.viewTicket"]) expect(html).toContain(text);
  for (const text of PAY) expect(html).not.toContain(text);
});

it("an online payment Stripe has not confirmed yet says so and never asks to be paid", () => {
  const html = render({ paid: false, status: "pending_payment" });
  expect(html).toContain("tracker.confirming");
  for (const text of [...PAY, "tracker.totalPaid", "tracker.viewTicket"]) expect(html).not.toContain(text);
});

it.each(["received", "preparing", "ready", "completed"])("an unpaid pay-later order keeps the pay QR (%s)", status => {
  const html = render({ paid: false, status });
  for (const text of PAY) expect(html).toContain(text);
  for (const text of ["tracker.paid\"", "tracker.viewTicket", "tracker.confirming"]) expect(html).not.toContain(text);
});

it("decides the pay state from paid and status alone", () => {
  expect(payStateOf({ paid: true, status: "received" })).toBe("paid");
  expect(payStateOf({ paid: false, status: "pending_payment" })).toBe("confirming");
  // A divided bill with parts still owed is not paid: the code stays.
  expect(payStateOf({ paid: false, status: "preparing" })).toBe("owed");
});

it("shows the promised pickup time in the restaurant time zone under a UTC host", () => {
  const html = render({ fulfilment: "pickup", pickup: {
    status: "confirmed", handoff_ref: "AB234", promised_at: "2026-12-11T18:30:00.000Z", time_zone: "America/Tijuana",
  } });
  expect(html).toContain("10:30 AM");
});
