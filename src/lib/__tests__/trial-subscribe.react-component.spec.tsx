import React from "react";
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlanLimits } from "@/lib/plan";
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => async () => true }));
vi.stubGlobal("React", React);
vi.mock("@/components/ui/icons.react-component", () => ({ CheckIcon: () => null }));
const { default: PlanTiers } = await import("@/components/dashboard/plan/PlanTiers.react-component");
it("D12 offers purchase of the current trial tier", () => {
  const html = renderToStaticMarkup(<PlanTiers current="servicio" trialing catalog={[
    { plan: "servicio", monthly_price: 699, order_fee: 1, max_tables: 15, max_staff: 10 } as PlanLimits,
  ]} currency="MXN" foundingNumber={null} foundersTaken={0} />);
  expect(html).toContain("plan.choose");
  expect(html).not.toContain('disabled=""');
});
it("keeps the current paid tier marked without another purchase button", () => {
  const html = renderToStaticMarkup(<PlanTiers current="servicio" catalog={[
    { plan: "servicio", monthly_price: 699, order_fee: 1, max_tables: 15, max_staff: 10 } as PlanLimits,
  ]} currency="MXN" foundingNumber={null} foundersTaken={0} />);
  expect(html).toContain('disabled=""');
  expect(html).not.toContain("plan.choose");
});
// 2026-12-22: the catalogue went from 1,499 to 1,899. A founder's own card has to
// read what Stripe charges them, and nobody else's may.
it("shows a founder the price they pay on their own plan, beside today's", () => {
  const casa = { plan: "casa", monthly_price: 1899, list_price: 1899, order_fee: 0, max_tables: 50, max_staff: null } as PlanLimits;
  const card = (founder: number | null, paid: number | null, current: "casa" | "servicio" = "casa") => renderToStaticMarkup(
    <PlanTiers current={current} catalog={[casa]} currency="MXN" foundingNumber={founder} foundersTaken={3} subscribedPrice={paid} />);
  expect(card(2, 1499)).toMatch(/1,499[\s\S]*<s>[^<]*1,899[\s\S]*plan\.foundingLocked/);
  expect(card(null, null)).not.toContain("<s>");
  expect(card(2, 699, "servicio")).not.toContain("699");
  expect(card(2, 1499)).toContain("plan.noOrderFee");
});
