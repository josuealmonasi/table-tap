import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recoverStockEmails } from "../stock-email";
import { stockEmailWork } from "../stock-email-work";
import { args, claim, day, finish, first, fixture, record, second } from "./stock-email-fixture";

const { readStockEmail, sendMail } = vi.hoisted(() => ({ readStockEmail: vi.fn(), sendMail: vi.fn() }));
vi.mock("@/lib/stock-email/read", () => ({ readStockEmail }));
vi.mock("@/lib/mail", () => ({ sendMail }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-05T05:30:00Z"));
  claim.mockResolvedValue({ data: true });
  readStockEmail.mockResolvedValue({ products: [], ingredients: [] });
  sendMail.mockResolvedValue({ sent: true });
});
afterEach(() => vi.useRealTimers());

it.each(["no entitled section", "locked", "suspended", "expired app trial"])("skips claims and deliveries when there is %s", async reason => {
  const f = fixture();
  if (reason === "no entitled section") f.restaurant.stock_email.products = false;
  if (reason === "locked") f.restaurant.plan_status = "locked";
  if (reason === "suspended") f.restaurant.suspended_at = "2026-12-04T12:00:00Z";
  if (reason === "expired app trial") Object.assign(f.restaurant, { plan_status: "trialing", trial_ends_at: "2026-12-04T12:00:00Z" });
  expect(await recoverStockEmails(f.context)).toMatchObject({ done: 0, failed: 0 });
  expect(claim).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
});

it("reads and mails only after the daily claim succeeds", async () => {
  claim.mockResolvedValue({ data: false });
  await recoverStockEmails(fixture().context);
  expect(readStockEmail).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
});

it("finishes an empty low-only day without mailing", async () => {
  expect(await recoverStockEmails(fixture("low").context)).toMatchObject({ done: 1, failed: 0 });
  expect(finish).toHaveBeenCalledWith(expect.objectContaining({ status: "empty" }), expect.any(Map));
  expect(finish.mock.calls[0][1].get("claimed_at")).toBe(new Date().toISOString());
  expect(sendMail).not.toHaveBeenCalled();
});

it("leaves the day retryable when an empty stock read used superseded settings", async () => {
  for (const change of [{ scope: "all" }, { ingredients: true }]) {
    const f = fixture("low");
    f.restaurant.plan_limits.allows_costs = true;
    f.restaurant.stock_email.ingredients = false;
    readStockEmail.mockImplementationOnce(async () => {
      Object.assign(f.restaurant.stock_email, change);
      return { products: [], ingredients: [] };
    });
    expect(await recoverStockEmails(f.context)).toMatchObject({ done: 0, failed: 1, pending: 1 });
  }
  expect(finish.mock.calls.map(([change]) => change.status)).toEqual(["failed", "failed"]);
  expect(sendMail).not.toHaveBeenCalled();
});

it("does not submit for a mailbox whose stop completed while the restaurant read was in flight", async () => {
  const f = fixture();
  f.readRestaurant.mockImplementationOnce(async () => {
    await Promise.resolve();
    f.recipients[0].status = "stopped";
  });

  await recoverStockEmails(f.context);

  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: second.email }));
});

it.each(["unsubscribed", "disabled", "locked", "suspended", "downgraded"])(
  "rechecks the recipient and restaurant before mailing the next mailbox (%s)", async change => {
    const f = fixture();
    sendMail.mockImplementationOnce(async () => {
      if (change === "unsubscribed") f.recipients[1].status = "stopped";
      if (change === "disabled") f.restaurant.stock_email.enabled = false;
      if (change === "locked") f.restaurant.plan_status = "locked";
      if (change === "suspended") f.restaurant.suspended_at = "2026-12-04T12:00:00Z";
      if (change === "downgraded") f.restaurant.plan_limits.allows_inventory = false;
      return { sent: true };
    });
    await recoverStockEmails(f.context);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: first.email }));
  },
);

it.each(["owner", "staff", "removed", "unverified", "changed email"])(
  "requires a current verified login for auto-confirmed mailboxes (%s)", async state => {
    const f = fixture();
    f.recipients[0].member_user_id = "user1";
    if (state === "owner") f.restaurant.owner_id = "user1";
    if (state !== "removed" && state !== "owner") f.staffIds.add("user1");
    f.users.set("user1", {
      email: state === "changed email" ? "other@example.test" : "FIRST@example.test",
      email_confirmed_at: state === "unverified" ? null : "2026-12-04T12:00:00Z",
    });
    await recoverStockEmails(f.context);
    const mailed = sendMail.mock.calls.map(([mail]) => mail.to);
    expect(mailed).toEqual(state === "owner" || state === "staff" ? [first.email, second.email] : [second.email]);
  },
);

it("records accepted mailboxes and resumes only outstanding mail after a row is replaced", async () => {
  const f = fixture();
  sendMail.mockResolvedValueOnce({ sent: true }).mockResolvedValueOnce({ sent: false, status: 429 });
  expect(await recoverStockEmails(f.context)).toMatchObject({ done: 0, failed: 1, pending: 1 });
  expect(claim).toHaveBeenCalledWith("stock_email_claim_v1", args);
  expect(record).toHaveBeenCalledExactlyOnceWith({ restaurant_id: "r1", send_day: day, email_key: "first@example.test" });
  expect(sendMail.mock.invocationCallOrder[0]).toBeLessThan(record.mock.invocationCallOrder[0]);
  const key = createHash("sha256").update("first@example.test").digest("hex");
  expect(sendMail).toHaveBeenNthCalledWith(1, expect.objectContaining({
    idempotencyKey: `stock-email/r1/${day}/${key}`,
    headers: { "List-Unsubscribe": expect.stringContaining("/api/stock-email/stop?t=first"),
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  }));

  Object.assign(f.recipients[0], { id: "new-row", email: "FIRST@example.test" });
  f.restaurant.stock_email_sends = [{ send_day: day, status: "failed", attempts: 1, claimed_at: "2026-12-05T05:30:00Z" }];
  sendMail.mockClear();
  expect(await recoverStockEmails(f.context)).toMatchObject({ done: 1, failed: 0, pending: 0 });
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: second.email }));
  expect(record).toHaveBeenLastCalledWith({ restaurant_id: "r1", send_day: day, email_key: second.email });
});

it("records a previously accepted provider key and retries a concurrent submission", async () => {
  sendMail.mockResolvedValueOnce({ sent: false, status: 409, code: "invalid_idempotent_request" })
    .mockResolvedValueOnce({ sent: false, status: 409, code: "concurrent_idempotent_requests" });
  expect(await recoverStockEmails(fixture().context)).toMatchObject({ done: 0, failed: 1 });
  expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ email_key: "first@example.test" }));
});

it("continues to another mailbox after a member lookup fails", async () => {
  const f = fixture();
  f.recipients[0].member_user_id = "user1";
  f.getUserById.mockResolvedValueOnce({ data: { user: null }, error: { status: 503 } });

  expect(await recoverStockEmails(f.context)).toMatchObject({ done: 0, failed: 1, pending: 1 });
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: second.email }));
  expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ email_key: second.email }));
});

it("does not retry an uncertain submission after its original provider key may have expired", async () => {
  vi.setSystemTime(new Date("2026-12-05T07:00:00Z"));
  const f = fixture();
  f.restaurant.stock_email.hour = 0;
  const stale = { send_day: day, status: "sending", attempts: 1, claimed_at: "2026-12-04T06:05:00Z" };
  f.restaurant.stock_email_sends = [stale];

  await recoverStockEmails(f.context);
  expect(sendMail).not.toHaveBeenCalled();

  // Reclaiming refreshes claimed_at, so a later claim cannot restart the provider window.
  Object.assign(stale, { attempts: 2, claimed_at: "2026-12-05T06:30:00Z" });
  await recoverStockEmails(f.context);
  expect(sendMail).not.toHaveBeenCalled();

  Object.assign(stale, { attempts: 1, claimed_at: "2026-12-04T22:00:00Z" });
  await recoverStockEmails(f.context);
  expect(sendMail.mock.calls.map(([mail]) => mail.to)).toEqual([first.email, second.email]);
});

it.each(["failed", "sending"])("retries yesterday's %s claim before 03:00 local only", async status => {
  vi.setSystemTime(new Date("2026-12-05T08:59:00Z"));
  const f = fixture();
  f.restaurant.stock_email_sends = [{ send_day: day, status, attempts: 1, claimed_at: "2026-12-05T05:30:00Z" }];
  await recoverStockEmails(f.context);
  expect(claim).toHaveBeenCalledExactlyOnceWith("stock_email_claim_v1", args);

  vi.setSystemTime(new Date("2026-12-05T09:00:00Z"));
  claim.mockClear();
  finish.mockClear();
  await recoverStockEmails({ ...f.context, deadline: Date.now() + 10_000 });
  expect(claim).not.toHaveBeenCalled();
  if (status === "sending") expect(finish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "failed" }), expect.any(Map));
  else expect(finish).not.toHaveBeenCalled();
});

it("reports today as due until the claim is terminal or fresh", async () => {
  const f = fixture();
  expect(await stockEmailWork(f.context.db, new Date())).toMatchObject([{ kind: "send", day }]);
  const active = { send_day: day, status: "sending", attempts: 1, claimed_at: new Date().toISOString() };
  f.restaurant.stock_email_sends = [active];
  expect(await stockEmailWork(f.context.db, new Date())).toEqual([]);
  active.status = "failed";
  expect(await stockEmailWork(f.context.db, new Date())).toMatchObject([{ kind: "send", day }]);
  active.attempts = 5;
  expect(await stockEmailWork(f.context.db, new Date())).toEqual([]);
});
