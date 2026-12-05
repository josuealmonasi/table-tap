import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recoverStockEmails } from "../stock-email";
import { stockEmailWork } from "../stock-email-work";
import type { RecoveryContext } from "../job";

const { readStockEmail, sendMail } = vi.hoisted(() => ({ readStockEmail: vi.fn(), sendMail: vi.fn() }));
vi.mock("@/lib/stock-email/read", () => ({ readStockEmail }));
vi.mock("@/lib/mail", () => ({ sendMail }));

const day = "2026-12-04";
const plan = { allows_inventory: true, allows_costs: false };
const args = { p_restaurant: "r1", p_day: day };
const first = { id: "p1", email: "First@example.test", stop_token: "first", member_user_id: null as string | null, status: "confirmed" };
const second = { ...first, id: "p2", email: "second@example.test", stop_token: "second" };
const claim = vi.fn();
const finish = vi.fn();
const record = vi.fn();

function fixture(scope: "low" | "all" = "all") {
  const restaurant = {
    id: "r1", name: "Bistro", owner_id: null as string | null, timezone: "America/Mexico_City",
    low_stock_threshold: 5, plan_status: "active", suspended_at: null as string | null, plan_limits: { ...plan },
    stock_email: { enabled: true, hour: 23, scope, days: [5], products: true, ingredients: true },
    stock_email_sends: [] as { send_day: string; status: string; attempts: number; claimed_at: string }[],
  };
  const recipients = [{ ...first }, { ...second }];
  const accepted = new Set<string>();
  const staffIds = new Set<string>();
  const users = new Map<string, { email: string; email_confirmed_at: string | null }>();
  const db = {
    rpc: claim,
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: users.get(id) ?? null } }) } },
    from: (table: string) => {
      const filters = new Map<string, unknown>();
      let delivery: { restaurant_id: string; send_day: string; email_key: string } | undefined;
      let offset = 0;
      const lookup = () => {
        switch (table) {
          case "restaurants": {
            const userId = String(filters.get("staff.user_id"));
            return { ...restaurant, staff: staffIds.has(userId) ? [{ user_id: userId }] : [] };
          }
          case "stock_email_recipients":
            return recipients.find(r => r.id === filters.get("id") && r.status === filters.get("status"));
          case "stock_email_deliveries":
            return accepted.has(`${delivery?.restaurant_id}/${delivery?.send_day}/${delivery?.email_key}`) ? delivery : null;
          case "stock_email_sends":
            return { send_day: filters.get("send_day"), claimed_at: "claim-time" };
        }
      };
      const query = {
        select: () => query, order: () => query, contains: () => query, gte: () => query, lte: () => query,
        update: (value: unknown) => { finish(value, filters); return query; },
        eq: (column: string, value: unknown) => { filters.set(column, value); return query; },
        match: (value: typeof delivery) => { delivery = value; return query; },
        range: (from: number) => { offset = from; return query; },
        returns: async () => ({ data: table === "restaurants" ? (offset === 0 ? [restaurant] : [])
          : recipients.filter(r => r.status === filters.get("status")).map(r => ({ ...r })) }),
        single: async () => ({ data: lookup() }),
        maybeSingle: async () => ({ data: lookup() }),
        upsert: async (value: NonNullable<typeof delivery>) => {
          record(value);
          accepted.add(`${value.restaurant_id}/${value.send_day}/${value.email_key}`);
          return {};
        },
      };
      return query;
    },
  };
  const context = { db, deadline: Date.now() + 10_000 } as unknown as RecoveryContext;
  return { context, restaurant, recipients, staffIds, users };
}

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
  expect(finish.mock.calls[0][1].get("claimed_at")).toBe("claim-time");
  expect(sendMail).not.toHaveBeenCalled();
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
