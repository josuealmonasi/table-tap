import { beforeEach, expect, it, vi } from "vitest";
import { recoverStockEmails } from "../stock-email";
import type { RecoveryContext } from "../job";

const { getPlan, readStockEmail, sendMail } = vi.hoisted(() => ({
  getPlan: vi.fn(), readStockEmail: vi.fn(), sendMail: vi.fn(),
}));
vi.mock("@/lib/plan-server", () => ({ getPlan }));
vi.mock("@/lib/stock-email/read", () => ({ readStockEmail }));
vi.mock("@/lib/mail", () => ({ sendMail }));

const restaurant = { id: "r1", name: "Bistro", owner_id: null, timezone: "UTC", low_stock_threshold: 5 };
const recipients = [{ id: "p1", email: "first@example.test", stop_token: "first" },
  { id: "p2", email: "second@example.test", stop_token: "second" }];
const filters = vi.fn();
const finish = vi.fn();
const claim = vi.fn();
function context(scope: "low" | "all" = "low"): RecoveryContext {
  const db = {
    rpc: claim,
    from: (table: string) => {
      const query = {
        select: () => query,
        update: (value: unknown) => { finish(value); return query; },
        eq: (column: string, value: unknown) => { filters(table, column, value); return query; },
        contains: () => query,
        order: () => table === "stock_email_recipients" ? Promise.resolve({ data: recipients }) : query,
        range: (from: number) => Promise.resolve({ data: from === 0
          ? [{ ...restaurant, stock_email: { enabled: true, hour: 0, scope } }] : [] }),
        single: async () => ({ data: { claimed_at: "claim-time" }, error: null }),
        maybeSingle: async () => ({ data: { send_day: "day" }, error: null }),
      };
      return query;
    },
  };
  return { db, deadline: Date.now() + 10_000 } as unknown as RecoveryContext;
}

beforeEach(() => {
  vi.resetAllMocks();
  getPlan.mockResolvedValue({ limits: { allows_inventory: true } });
  claim.mockResolvedValue({ data: true, error: null });
  readStockEmail.mockResolvedValue({ products: [], ingredients: [] });
  sendMail.mockResolvedValue({ sent: true });
});

it("skips the claim when the plan tracks no stock", async () => {
  getPlan.mockResolvedValue({ limits: {} });
  expect(await recoverStockEmails(context())).toMatchObject({ done: 0, failed: 0 });
  expect(claim).not.toHaveBeenCalled();
  expect(readStockEmail).not.toHaveBeenCalled();
});

it("reads and mails only after the daily claim succeeds", async () => {
  claim.mockResolvedValue({ data: false, error: null });
  await recoverStockEmails(context());
  expect(readStockEmail).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
});

it("finishes an empty low-only day without mailing", async () => {
  expect(await recoverStockEmails(context())).toMatchObject({ done: 1, failed: 0 });
  expect(finish).toHaveBeenCalledWith(expect.objectContaining({ status: "empty", finished_at: expect.any(String) }));
  expect(sendMail).not.toHaveBeenCalled();
  expect(filters).toHaveBeenCalledWith("stock_email_sends", "restaurant_id", "r1");
  expect(filters).toHaveBeenCalledWith("stock_email_sends", "claimed_at", "claim-time");
});

it("sends an empty all-items report separately to the confirmed addresses, with stable recipient keys", async () => {
  expect(await recoverStockEmails(context("all"))).toMatchObject({ done: 1, failed: 0 });
  const day = new Date().toISOString().slice(0, 10);
  expect(claim).toHaveBeenCalledWith("stock_email_claim_v1", { p_restaurant: "r1", p_day: day });
  expect(filters).toHaveBeenCalledWith("stock_email_recipients", "restaurant_id", "r1");
  expect(filters).toHaveBeenCalledWith("stock_email_recipients", "status", "confirmed");
  expect(sendMail).toHaveBeenCalledTimes(2);
  expect(sendMail).toHaveBeenNthCalledWith(1, expect.objectContaining({
    to: "first@example.test", idempotencyKey: `stock-email/r1/${day}/p1`,
    headers: { "List-Unsubscribe": expect.stringContaining("/api/stock-email/stop?t=first"),
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  }));
  expect(sendMail).toHaveBeenNthCalledWith(2, expect.objectContaining({
    to: "second@example.test", idempotencyKey: `stock-email/r1/${day}/p2`,
  }));
  expect(finish).toHaveBeenCalledWith(expect.objectContaining({ status: "sent" }));
});

it("leaves a provider failure retryable while continuing to the other address", async () => {
  sendMail.mockResolvedValueOnce({ sent: false, reason: "failed", status: 429 });
  expect(await recoverStockEmails(context("all"))).toMatchObject({ done: 0, failed: 1, pending: 1 });
  expect(sendMail).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
});

it("recognizes a previously used provider key after stock changes, but retries a concurrent send", async () => {
  sendMail.mockResolvedValueOnce({ sent: false, reason: "failed", status: 409, code: "invalid_idempotent_request" });
  expect(await recoverStockEmails(context("all"))).toMatchObject({ done: 1, failed: 0 });

  sendMail.mockResolvedValueOnce({ sent: false, reason: "failed", status: 409, code: "concurrent_idempotent_requests" });
  expect(await recoverStockEmails(context("all"))).toMatchObject({ done: 0, failed: 1 });
});
