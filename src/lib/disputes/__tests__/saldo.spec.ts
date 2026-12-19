import { expect, it } from "vitest";
import { fixture } from "./fixtures";
import { disputeOwnership } from "../ownership";
import { readSaldoClawbacks, saldoClawbacks, type SaldoClawback } from "../saldo";

const row = (over: Partial<SaldoClawback>): SaldoClawback => ({ source: "dispute", status: "open", amount_cents: 10000,
  frozen_cents: 7000, debited_cents: 0, shortfall_cents: 3000, ...over });

it("sums what is open apart from what is already gone, in pesos", () => {
  expect(saldoClawbacks([row({}), row({ status: "review", frozen_cents: 10000, shortfall_cents: 0 }),
    row({ status: "applied", frozen_cents: 0, debited_cents: 6000, shortfall_cents: 4000 }),
    row({ source: "refund", status: "applied", amount_cents: 2050, frozen_cents: 0, debited_cents: 2050, shortfall_cents: 0 }),
    row({ source: "refund", status: "released", frozen_cents: 0, shortfall_cents: 0 })]))
    .toEqual({ disputed: 200, frozen: 170, openShortfall: 30, refunded: 20.5, debited: 80.5, shortfall: 40, review: 1 });
});

it("says nothing when nothing is open or taken", () => {
  expect(saldoClawbacks([])).toBeNull();
  expect(saldoClawbacks([row({ status: "released", frozen_cents: 0, shortfall_cents: 0 })])).toBeNull();
});

it("reads one restaurant in the configured Stripe mode", async () => {
  const f = fixture();
  f.tables.saldo_clawbacks = [{ ...row({}), restaurant_id: "original", livemode: false },
    { ...row({}), restaurant_id: "other", livemode: false }, { ...row({}), restaurant_id: "original", livemode: true }];
  expect(await readSaldoClawbacks(f.db, "original")).toMatchObject({ disputed: 100 });
});

it("owns a top-up's charge by account, mode and intent together, and links no order", async () => {
  const f = fixture(); f.tables.diner_checkouts = [];
  f.tables.saldo_fundings = [{ id: "f", restaurant_id: "venue", stripe_payment_intent: "pi", stripe_account_id: "acct_old", livemode: false }];
  expect(await disputeOwnership(f.db, "acct_old", false, "pi")).toEqual({ restaurantId: "venue", matched: true, orderIds: [], checkoutId: null, accountCheckoutId: null });
  expect(await disputeOwnership(f.db, "acct_old", true, "pi")).toMatchObject({ restaurantId: null, matched: false });
  // Not credited yet: the restaurant is known, the charge is not.
  expect(await disputeOwnership(f.db, "acct_old", false, "pi_other")).toMatchObject({ restaurantId: "venue", matched: false });
  f.tables.saldo_fundings.push({ ...f.tables.saldo_fundings[0], id: "g", restaurant_id: "second" });
  await expect(disputeOwnership(f.db, "acct_old", false, "pi")).rejects.toThrow("Conflicting dispute ownership");
  expect(await disputeOwnership(f.db, "acct_old", false, "pi_other")).toMatchObject({ restaurantId: null, matched: false });
});
