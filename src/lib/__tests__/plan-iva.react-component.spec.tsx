import React from "react";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlanLimits } from "@/lib/plan";
import terms from "@/lib/legal/terms-es.json";
import { priceNoticeMail } from "@/lib/recovery/price-notice-mail";

vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/ui/ConfirmDialog.react-component", () => ({ useConfirm: () => async () => true }));
vi.mock("@/components/ui/icons.react-component", () => ({ CheckIcon: () => null }));
vi.stubGlobal("React", React);
const { default: PlanTiers } = await import("@/components/dashboard/plan/PlanTiers.react-component");

// Owner, 2026-12-25: plan prices include IVA. The terms used to say they did
// not, while the checkout charged exactly the listed price. Four places state
// one fact, so they are held together here.
const card = (plan: string, monthly_price: number) =>
  renderToStaticMarkup(
    <PlanTiers current="caja" catalog={[{ plan, monthly_price, order_fee: 0, max_tables: 15, max_staff: 10 } as PlanLimits]}
      currency="MXN" foundingNumber={null} foundersTaken={50} />,
  );

it("says a paid plan's price includes IVA, and says nothing on the free one", () => {
  expect(card("servicio", 899)).toContain("plan.vatIncluded");
  expect(card("carta", 0)).not.toContain("plan.vatIncluded");
});

it("says so in the terms and in the email about a new price", () => {
  const text = terms.clauses.flatMap(c => c.paragraphs).join("\n");
  expect(text).toContain("incluyen el Impuesto al Valor Agregado (IVA)");
  expect(text).not.toContain("no incluyen impuestos");
  const mail = JSON.stringify(priceNoticeMail({ current: 899, next: 999, interval: "month", effectiveAt: "2027-02-01T00:00:00Z", link: "https://x.test" }));
  expect(mail).toContain("IVA incluido");
  const year = JSON.stringify(priceNoticeMail({ current: 8990, next: 9990, interval: "year", effectiveAt: "2027-02-01T00:00:00Z", link: "https://x.test" }));
  expect(year).toMatch(/precio anual[\s\S]*IVA incluido/);
});

it("adds no tax on top when a plan is bought", () => {
  for (const file of ["src/lib/billing-price.ts", "src/lib/billing-checkout.ts", "src/lib/recovery/price-moves.ts"]) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(/automatic_tax|tax_rates|tax_behavior:\s*"exclusive"/);
  }
});
