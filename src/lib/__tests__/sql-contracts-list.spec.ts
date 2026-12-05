import { expect, it } from "vitest";
import { cases } from "../../../scripts/sql-contracts/cases.mjs";

const money = [
  "check_refund_allocations",
  "check_receipt_allocations",
  "guard_receipt_money",
  "immutable_allocation",
  "guard_refund_attempt_request_v1",
  "check_return_header",
  "start_refund_due_fee_apply",
  "start_refund_due_fee_v2",
  "advance_refund_due_fee_v2",
  "close_divided_bill",
  "account_change",
  "settle_offline_sale_v3",
  "record_offline_sale_v3",
];

const remaining = [
  "stamp_refund_due_charge",
  "join_bill_split",
  "sitting_split_debt",
  "keep_account_journal_source_v1",
  "account_journal_expected_v1",
  "record_offline_receipt_v1",
  "guard_offline_audit",
  "cash_shifts_for_day_v2",
  "attach_loyalty_card_v1",
  "bind_diner_coupon",
  "bind_redemption_checkout",
  "complete_when_paid",
  "enqueue_kitchen_ticket",
];

it.each([...money, ...remaining])("registers exactly one SQL contract for %s", name => {
  const matches = cases.filter(([caseName]) => caseName === name);
  expect(matches).toHaveLength(1);
  expect(typeof matches[0][1]).toBe("function");
});

it("runs the money contracts first", () => {
  expect(cases.slice(0, money.length).map(([name]) => name)).toEqual(money);
});
