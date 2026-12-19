import { expect, test } from "vitest";
import { inferPlan } from "../../../scripts/register-subscription-prices.mjs";

const plans = ["carta", "caja", "casa"];
const sub = (plan: string | undefined, name: string, items = 1) => ({
  metadata: plan ? { plan } : {},
  items: { data: Array.from({ length: items }, () => ({ price: { id: "price_old", product: { name } } })) },
});

test("registers a legacy Price when metadata and product name agree", () => {
  expect(inferPlan(sub("caja", "TableTap Caja"), plans)).toEqual({ price: "price_old", plan: "caja" });
});

test("leaves a Price alone when metadata and product name disagree", () => {
  expect(inferPlan(sub("casa", "TableTap Caja"), plans)).toHaveProperty("skip");
});

test("leaves unknown plans and multi-item subscriptions alone", () => {
  expect(inferPlan(sub(undefined, "TableTap Caja"), plans)).toHaveProperty("skip");
  expect(inferPlan(sub("caja", "Something else"), plans)).toHaveProperty("skip");
  expect(inferPlan(sub("caja", "TableTap Caja", 2), plans)).toHaveProperty("skip");
});
