import { beforeEach, expect, it, vi } from "vitest";
import { fixture, old } from "./fixtures";
import { reconcileSavedRefund, type SavedRefund } from "../refund-item";
import { recoverRefunds } from "../refunds";

vi.mock("@/lib/stripe", () => ({ stripe: {} }));
const attempt: SavedRefund = { id: "attempt", restaurant_id: "r1", due_id: "due", amount: 10, currency: "MXN",
  stripe_refund_id: "re", stripe_account_id: "acct_old", stripe_payment_intent: "pi", created_at: old,
  refunds_due: { stripe_payment_intent: "pi", stripe_account_id: "acct_old", currency: "MXN", amount: 10,
    table_label: "7", account_name: null } };
const provider = { id: "re", status: "succeeded", amount: 1000, currency: "mxn", payment_intent: "pi" };
let f: ReturnType<typeof fixture>;
beforeEach(() => { f = fixture(); f.client.refunds.retrieve.mockResolvedValue(provider); });

it("finishes a saved duplicate-payment refund through the locked writer", async () => {
  expect(await reconcileSavedRefund(f.context, attempt)).toBe(true);
  expect(f.rpc).toHaveBeenCalledWith("finish_refund_due_attempt_v3", expect.objectContaining({
    p_restaurant: "r1", p_due: "due", p_attempt: "attempt", p_status: "succeeded",
    p_refunds: [expect.objectContaining({ id: "re", amount_cents: 1000, currency: "MXN", account: "acct_old" })],
  }));
  expect(f.client.refunds.create).not.toHaveBeenCalled();
});

it.each([{ id: "re_other" }, { amount: 999 }, { currency: "usd" }, { payment_intent: "pi_other" }, { status: "unknown" }])(
  "rejects mismatched provider evidence %j without recording any money", async patch => {
    f.client.refunds.retrieve.mockResolvedValue({ ...provider, ...patch });
    await expect(reconcileSavedRefund(f.context, attempt)).rejects.toThrow("provider evidence");
    expect(f.rpc).not.toHaveBeenCalled();
  },
);
it("rejects a changed charge account before contacting Stripe", async () => {
  await expect(reconcileSavedRefund(f.context, { ...attempt, stripe_account_id: "acct_new" })).rejects.toThrow("original charge");
  expect(f.client.refunds.retrieve).not.toHaveBeenCalled();
  expect(f.rpc).not.toHaveBeenCalled();
});

it.each(["pending", "requires_action"])("keeps Stripe's %s refund pending and never creates one", async status => {
  f.client.refunds.retrieve.mockResolvedValue({ ...provider, status });
  f.rpc.mockResolvedValue({ data: { outcome: "pending" }, error: null });
  expect(await reconcileSavedRefund(f.context, attempt)).toBe(false);
  expect(f.rpc).toHaveBeenCalledTimes(1);
  expect(f.client.refunds.create).not.toHaveBeenCalled();
});

it.each(["failed", "canceled"])("records a %s provider refund and leaves any replacement to a manager", async status => {
  f.client.refunds.retrieve.mockResolvedValue({ ...provider, status });
  await expect(reconcileSavedRefund(f.context, attempt)).rejects.toThrow("refund failed");
  expect(f.rpc.mock.calls.map(([name]) => name)).toEqual(["finish_refund_due_attempt_v3"]);
  expect(f.client.refunds.create).not.toHaveBeenCalled();
});

it.each(["stale", "missing"])("does not claim completion when SQL refuses the snapshot (%s)", async outcome => {
  f.rpc.mockResolvedValue({ data: { outcome }, error: null });
  expect(await reconcileSavedRefund(f.context, attempt)).toBe(false);
  expect(f.rpc).toHaveBeenCalledTimes(1);
});

it("sets aside a saved order refund after the third finisher conflict", async () => {
  const row = { ...attempt, due_id: undefined, operation_id: "op", origin: "app",
    provider_status: "pending", recovery_failures: 2,
    refund_operations: { id: "op", source: "stripe", status: "processing", currency: "MXN",
      stripe_account_id: "acct_old", stripe_payment_intent: "pi" } };
  f.tables.refund_attempts = [row];
  f.rpc.mockResolvedValue({ data: { outcome: "conflict" }, error: null });

  expect(await recoverRefunds(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0, needs_review: 1 });
  expect(row.recovery_failures).toBe(3);
  expect(await recoverRefunds(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0, needs_review: 1 });
  expect(f.rpc.mock.calls.map(([name]) => name)).toEqual(["finish_refund_operation_v2"]);
});

it("never discovers an attempt without a provider ID or a terminal attempt", async () => {
  f.tables.refund_due_attempts = [
    { ...attempt, stripe_refund_id: null, provider_status: "pending" },
    { ...attempt, id: "finished", provider_status: "succeeded" },
  ];
  expect(await recoverRefunds(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0 });
  expect(f.client.refunds.retrieve).not.toHaveBeenCalled();
  expect(f.rpc).not.toHaveBeenCalled();
});

it("an unavailable order-refund query does not stop duplicate-payment recovery", async () => {
  f.errors.refund_attempts = "unavailable";
  f.tables.refund_due_attempts = [{ ...attempt, provider_status: "pending" }];
  f.rpc.mockImplementation(async name => {
    if (name === "finish_refund_due_attempt_v3") f.tables.refund_due_attempts = [];
    return { data: { outcome: "completed" }, error: null };
  });
  const result = await recoverRefunds(f.context);
  expect(result).toMatchObject({ done: 1, pending: null, failed: 2, observation_failed: true });
  expect(result.needs_review).toBeUndefined();
  expect(f.client.refunds.retrieve).toHaveBeenCalledOnce();
});

it("rings the existing refund-due bell once for that restaurant across repeated overdue sweeps", async () => {
  f.tables.refund_due_attempts = [{ ...attempt, provider_status: "pending" }];
  f.client.refunds.retrieve.mockResolvedValue({ ...provider, status: "pending" });
  f.rpc.mockResolvedValue({ data: { outcome: "pending" }, error: null });
  await recoverRefunds(f.context);
  await recoverRefunds(f.context);
  expect(f.tables.notifications).toHaveLength(1);
  expect(f.tables.notifications[0]).toMatchObject({ restaurant_id: "r1", kind: "refund_due",
    data: { amount: 10, currency: "MXN", table: "7", account: null } });
  expect(f.calls.filter(c => c.method === "upsert")[0].args[1]).toEqual({ onConflict: "id", ignoreDuplicates: true });
});

it("rings again for a later stuck refund at the same restaurant, with that case's amount and table", async () => {
  f.client.refunds.retrieve.mockResolvedValue({ ...provider, status: "pending" });
  f.rpc.mockResolvedValue({ data: { outcome: "pending" }, error: null });
  f.tables.refund_due_attempts = [{ ...attempt, provider_status: "pending" }];
  await recoverRefunds(f.context);
  // The first case resolves; months later a different duplicate refund sticks.
  f.tables.refund_due_attempts = [{ ...attempt, id: "attempt2", due_id: "due2", amount: 25, provider_status: "pending",
    refunds_due: { ...attempt.refunds_due!, amount: 25, table_label: "12" } }];
  f.client.refunds.retrieve.mockResolvedValue({ ...provider, amount: 2500, status: "pending" });
  await recoverRefunds(f.context);
  expect(f.tables.notifications).toHaveLength(2);
  expect(f.tables.notifications[1]).toMatchObject({ restaurant_id: "r1", kind: "refund_due",
    data: { amount: 25, currency: "MXN", table: "12" } });
  expect(f.tables.notifications[0].id).not.toBe(f.tables.notifications[1].id);
});

it("N9: reminds both concurrently overdue restaurants while the oldest stays stuck", async () => {
  f.tables.refund_due_attempts = [
    { ...attempt, provider_status: "pending" },
    { ...attempt, id: "attempt-b", restaurant_id: "r2", due_id: "due-b", provider_status: "pending",
      created_at: new Date(Date.parse(old) + 3600_000).toISOString() },
  ];
  f.client.refunds.retrieve.mockResolvedValue({ ...provider, status: "pending" });
  f.rpc.mockResolvedValue({ data: { outcome: "pending" }, error: null });
  await recoverRefunds(f.context);
  await recoverRefunds(f.context);
  expect(f.tables.notifications.map(row => row.restaurant_id).sort()).toEqual(["r1", "r2"]);
});

it("N9: a refund recovered in this run needs no overdue reminder", async () => {
  f.tables.refund_due_attempts = [{ ...attempt, provider_status: "pending" }];
  f.rpc.mockImplementation(async () => {
    f.tables.refund_due_attempts = [];
    return { data: { outcome: "completed" }, error: null };
  });
  await recoverRefunds(f.context);
  expect(f.tables.notifications ?? []).toEqual([]);
});

it("sets aside stuck order and duplicate-payment refunds while a recovering attempt settles", async () => {
  const stuckDue = { ...attempt, stripe_refund_id: "re_stuck_due" };
  const stuckOrder = { ...attempt, due_id: undefined, operation_id: "op", origin: "app", stripe_refund_id: "re_stuck_order",
    refund_operations: { id: "op", source: "stripe", status: "processing", currency: "MXN",
      stripe_account_id: "acct_old", stripe_payment_intent: "pi" } };
  const recovering = { ...attempt, id: "recovering", due_id: "due2", provider_status: "pending" };
  f.tables.refund_due_attempts = [stuckDue, recovering];
  f.tables.refund_attempts = [stuckOrder];
  let available = false;
  f.client.refunds.retrieve.mockImplementation(async id =>
    ({ ...provider, id, amount: id === "re" && available ? 1000 : 999 }));
  f.rpc.mockImplementation(async name => {
    if (name === "finish_refund_due_attempt_v3") recovering.provider_status = "succeeded";
    return { data: { outcome: "completed" }, error: null };
  });

  expect(await recoverRefunds(f.context)).toMatchObject({ done: 0, pending: 3, failed: 3, needs_review: 0 });
  available = true;
  expect(await recoverRefunds(f.context)).toMatchObject({ done: 1, pending: 2, failed: 2, needs_review: 0 });
  expect(recovering).toMatchObject({ provider_status: "succeeded", recovery_failures: null });
  expect(await recoverRefunds(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0, needs_review: 2 });
  expect(stuckDue).toMatchObject({ recovery_failures: 3 });
  expect(stuckOrder).toMatchObject({ recovery_failures: 3 });
  const reads = f.client.refunds.retrieve.mock.calls.length;
  expect(await recoverRefunds(f.context)).toMatchObject({ done: 0, pending: 0, failed: 0, needs_review: 2 });
  expect(f.client.refunds.retrieve).toHaveBeenCalledTimes(reads);
  expect(f.rpc.mock.calls.map(([name]) => name)).toEqual(["finish_refund_due_attempt_v3", "enqueue_fee_reconcile"]);
  expect(f.client.refunds.create).not.toHaveBeenCalled();
});
