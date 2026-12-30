import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { jobs, context, drain, githubAuth, expired, heartbeat, rpc, probe, insert, mailConfigured, stockWork, pickupDue, weeklyDue } = vi.hoisted(() => ({
  jobs: { stock: vi.fn(), refunds: vi.fn(), fees: vi.fn(), subscriptions: vi.fn(), disputes: vi.fn(), accounting: vi.fn(),
    price_notices: vi.fn(), price_moves: vi.fn(), price_catalogue: vi.fn(), price_recipients: vi.fn(),
    trial_reminders: vi.fn(), stock_email: vi.fn(), daily_digest: vi.fn(), checkouts: vi.fn(), pickup_ready: vi.fn(),
    saldo_loads: vi.fn(), weekly_report: vi.fn() },
  context: vi.fn(), drain: vi.fn(), githubAuth: vi.fn(), expired: vi.fn(), heartbeat: vi.fn(), rpc: vi.fn(),
  probe: vi.fn(), insert: vi.fn(), mailConfigured: vi.fn(), stockWork: vi.fn(), pickupDue: vi.fn(), weeklyDue: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc,
  from: () => {
    const q = { select: () => q, eq: () => q, order: () => q, limit: () => q, gte: expired, maybeSingle: heartbeat,
      insert, delete: () => q, lt: async () => ({ error: null }) };
    return q;
  },
}) }));
vi.mock("@/lib/github-cron-auth", () => ({ githubCronAuthorized: githubAuth }));
vi.mock("../signed-auth", () => ({ signedRecoveryAuthorized: async () => true }));
vi.mock("@/lib/mail", () => ({ mailConfigured }));
vi.mock("@/lib/ticket-email", () => ({ drainTicketEmailQueue: drain }));
vi.mock("../context", () => ({ recoveryContext: context }));
vi.mock("../stock", () => ({ recoverStock: jobs.stock }));
vi.mock("../refunds", () => ({ recoverRefunds: jobs.refunds }));
vi.mock("../fees", () => ({ recoverFees: jobs.fees }));
vi.mock("../subscriptions", () => ({ recoverSubscriptions: jobs.subscriptions }));
vi.mock("../disputes", () => ({ recoverDisputes: jobs.disputes }));
vi.mock("../price-notices", () => ({ recoverPriceNotices: jobs.price_notices }));
vi.mock("../stock-email", () => ({ recoverStockEmails: jobs.stock_email }));
vi.mock("../stock-email-work", () => ({ stockEmailWork: stockWork }));
vi.mock("../daily-digest", () => ({ recoverDailyDigests: jobs.daily_digest }));
vi.mock("../weekly-report", () => ({ recoverWeeklyReports: jobs.weekly_report, WEEKLY_AGE_BASIS: "restaurant local Monday 08:00" }));
vi.mock("../trial-reminders", () => ({ recoverTrialReminders: jobs.trial_reminders }));
vi.mock("../price-recipients", () => ({ recoverPriceRecipients: jobs.price_recipients }));
vi.mock("../price-moves", () => ({ recoverPriceMoves: jobs.price_moves, recoverPriceCatalogue: jobs.price_catalogue }));
vi.mock("../accounting-purge", () => ({ purgeAccounting: jobs.accounting }));
vi.mock("../checkouts", () => ({ recoverCheckouts: jobs.checkouts }));
vi.mock("../saldo-loads", () => ({ recoverSaldoLoads: jobs.saldo_loads, saldoRecoveryDue: async () => false,
  saldoReviewCount: async () => 4 }));
vi.mock("../pickup-ready", () => ({ recoverPickupReady: jobs.pickup_ready }));
const { GET, POST } = await import("@/app/api/cron/recover/route");
const clean = { done: 0, pending: 0, failed: 0, oldest_pending_at: null, oldest_pending_age_seconds: null, age_basis: "created_at" };
const drained = { claimed: 3, sent: 2, retrying: 1, failed: 0, released: 0, errors: 0 };
const idle = {
  stock: false, fees: false, disputes: false, trial_reminders: false, daily_digest: false,
  order_refunds: false, duplicate_refunds: false, refunds_needs_review: 2,
  unpaid_subscriptions: false, lapsed_subscriptions: false, missing_periods: false, unlinked_subscriptions: false,
  checkout_bound_live: false, checkout_unbound_live: false, checkout_bound_test: false, checkout_unbound_test: false,
  checkouts_needs_review: 3, price_recipients: false, price_notices: false, price_moves: false, price_catalogue: false,
  accounting: false, ticket_emails: false, ticket_expiry: false,
};
const request = (authorization?: string) => new NextRequest("https://test/api/cron/recover", {
  headers: authorization === undefined ? {} : { authorization },
});
beforeEach(() => {
  vi.clearAllMocks();
  githubAuth.mockResolvedValue({ status: "unauthorized" });
  vi.stubEnv("CRON_SECRET", "cron-test-secret");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  context.mockReturnValue({});
  Object.values(jobs).forEach(job => job.mockResolvedValue(clean));
  drain.mockResolvedValue(drained);
  expired.mockResolvedValue({ count: 0, error: null });
  heartbeat.mockResolvedValue({ data: null, error: null });
  rpc.mockImplementation((name: string) => name === "pickup_ready_due_v1"
    ? { abortSignal: () => pickupDue() } : name === "weekly_reports_work_v1" ? { abortSignal: () => weeklyDue() } : { abortSignal: () => ({ single: probe }) });
  pickupDue.mockResolvedValue({ data: false, error: null });
  weeklyDue.mockResolvedValue({ data: false, error: null });
  probe.mockResolvedValue({ data: null, error: { message: "RPC unavailable" } });
  insert.mockResolvedValue({ error: null });
  mailConfigured.mockReturnValue(true);
  stockWork.mockResolvedValue([]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

it.each([undefined, "", "Bearer wrong", "Bearer cron-test-secreu", "Basic cron-test-secret", "bearer cron-test-secret"])(
  "refuses an unauthorized cron request (%s) before making any client", async authorization => {
    expect((await GET(request(authorization))).status).toBe(401);
    expect(context).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    Object.values(jobs).forEach(job => expect(job).not.toHaveBeenCalled());
  },
);
it.each([undefined, ""])("refuses a missing or empty configured secret (%s)", async secret => {
  vi.stubEnv("CRON_SECRET", secret);
  expect((await GET(request(`Bearer ${secret ?? ""}`))).status).toBe(401);
  expect(context).not.toHaveBeenCalled();
});
it("runs every job without a user session and returns uncached per-job counts", async () => {
  const result = await GET(request("Bearer cron-test-secret"));
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(await result.json()).toEqual({ jobs: { stock: clean, refunds: clean, fees: clean, subscriptions: clean, disputes: clean, accounting: clean, price_notices: clean, price_moves: clean, price_catalogue: clean, price_recipients: clean, trial_reminders: clean, daily_digest: clean, stock_email: clean, checkouts: clean, pickup_ready: clean, saldo_loads: clean, weekly_report: clean }, tickets: { ...drained, expired: 0 },
    scheduler: { ok: true, status: "skipped: no scheduler on dev" } });
  expect(context).toHaveBeenCalledTimes(17);
  // Only the accounting purge asks for the longer per-request cap.
  expect(context.mock.calls.filter(args => args[0] === 5_000)).toHaveLength(1);
  expect(githubAuth).not.toHaveBeenCalled();
});
it("accepts the verified scheduler identity without a shared cron secret", async () => {
  vi.stubEnv("CRON_SECRET", undefined);
  githubAuth.mockResolvedValue({ status: "authorized", heartbeatAt: null });
  expect((await GET(request("Bearer fixture-identity"))).status).toBe(200);
  expect(githubAuth).toHaveBeenCalledOnce();
  expect(context).toHaveBeenCalledTimes(17);
  expect(heartbeat).not.toHaveBeenCalled();
});
it("skips every job on GitHub backup when the database recently succeeded", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  githubAuth.mockResolvedValue({ status: "authorized", heartbeatAt: new Date().toISOString() });
  const response = await GET(request("Bearer fixture-identity"));
  expect(await response.json()).toMatchObject({ skipped: "database_healthy", scheduler: { ok: true } });
  expect(heartbeat).not.toHaveBeenCalled();
  expect(context).not.toHaveBeenCalled();
  expect(drain).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});
it.each(["stale", "unreadable"])("runs the GitHub backup when the primary heartbeat is %s", async state => {
  vi.stubEnv("VERCEL_ENV", "production");
  githubAuth.mockResolvedValue({
    status: "authorized",
    heartbeatAt: state === "stale" ? new Date(Date.now() - 16 * 60_000).toISOString() : null,
  });
  expect(await (await GET(request("Bearer fixture-identity"))).json()).toMatchObject({ scheduler: { ok: false } });
  expect(context).toHaveBeenCalledTimes(17);
  expect(heartbeat).not.toHaveBeenCalled();
});
it.each([
  ["unauthorized", 401, "Unauthorized"],
  ["unavailable", 503, "Service unavailable"],
])("refuses GitHub authorization result %s before starting recovery", async (result, status, error) => {
  githubAuth.mockResolvedValue({ status: result });
  const response = await GET(request("Bearer fixture-identity"));
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
  expect(context).not.toHaveBeenCalled();
  expect(drain).not.toHaveBeenCalled();
  Object.values(jobs).forEach(job => expect(job).not.toHaveBeenCalled());
});
it("audit #648: the database's five-minute job POSTs with the same bearer, and nothing else gets in", async () => {
  const post = (authorization?: string) => new NextRequest("https://test/api/cron/recover", { method: "POST", headers: authorization ? { authorization } : {} });
  expect((await POST(post("Bearer cron-test-secret"))).status).toBe(200);
  expect(context).toHaveBeenCalledTimes(17);
  vi.clearAllMocks(); githubAuth.mockResolvedValue({ status: "unauthorized" });
  for (const authorization of [undefined, "Bearer wrong", "Bearer cron-test-secreT"]) expect((await POST(post(authorization))).status).toBe(401);
  expect(context).not.toHaveBeenCalled();
});
it("audit #648: reports the ticket drain, with tickets the claim expired during this run", async () => {
  expired.mockResolvedValue({ count: 2, error: null });
  expect((await (await GET(request("Bearer cron-test-secret"))).json()).tickets).toEqual({ ...drained, expired: 2 });
  expect(expired.mock.calls[0][0]).toBe("finished_at");
  expired.mockResolvedValue({ count: null, error: { message: "down" } });
  expect((await (await GET(request("Bearer cron-test-secret"))).json()).tickets).toMatchObject({ errors: 1 });
  drain.mockRejectedValue(new Error("boom"));
  expect((await (await GET(request("Bearer cron-test-secret"))).json()).tickets).toBeNull();
});
it("a failed job cannot prevent the other jobs from running", async () => {
  jobs.stock.mockRejectedValue(new Error("database unavailable"));
  const result = await GET(request("Bearer cron-test-secret"));
  expect((await result.json()).jobs.stock).toMatchObject({ failed: 1, pending: null, observation_failed: true });
  expect(jobs.refunds).toHaveBeenCalledOnce();
  expect(jobs.fees).toHaveBeenCalledOnce();
  expect(jobs.subscriptions).toHaveBeenCalledOnce();
});

const signed = () => new NextRequest("https://test/api/cron/recover", {
  method: "POST", headers: { "x-recover-signature": "fixture" },
});
const atMinute = (minute: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 4, 12, minute)));
};

it("skips idle jobs and still reports review counts and writes the signed heartbeat", async () => {
  atMinute(30);
  probe.mockResolvedValue({ data: idle, error: null });
  const response = await POST(new NextRequest("https://test/api/cron/recover", {
    method: "POST", headers: { "x-recover-signature": "fixture" },
  }));
  const body = await response.json();
  expect(rpc.mock.calls).toEqual([["recovery_work_due_v1"], ["pickup_ready_due_v1"], ["weekly_reports_work_v1"]]);
  expect(Object.keys(body.jobs).sort()).toEqual(Object.keys(jobs).sort());
  expect(body.jobs.refunds).toEqual({ ...clean, needs_review: 2 });
  expect(body.jobs.checkouts).toEqual({ ...clean, needs_review: 3 });
  expect(body.jobs.saldo_loads).toEqual({ ...clean, needs_review: 4 });
  expect(body.tickets).toEqual({ claimed: 0, sent: 0, retrying: 0, failed: 0, released: 0, errors: 0, expired: 0 });
  expect(insert).toHaveBeenCalledExactlyOnceWith({ source: "database", ok: true });
  expect(context).not.toHaveBeenCalled();
  expect(drain).not.toHaveBeenCalled();
  expect(expired).not.toHaveBeenCalled();
  Object.values(jobs).forEach(job => expect(job).not.toHaveBeenCalled());
});

it("uses the checkout flags for the configured Stripe mode", async () => {
  atMinute(30);
  probe.mockResolvedValue({ data: { ...idle, checkout_bound_live: true }, error: null });
  await POST(signed());
  expect(drain).not.toHaveBeenCalled();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_fixture");
  await POST(signed());
  expect(drain).toHaveBeenCalledOnce();
  Object.values(jobs).forEach(job => expect(job).toHaveBeenCalledOnce());
});

it("runs stock email recovery on an otherwise idle signed run when a report is due or retryable", async () => {
  atMinute(30);
  probe.mockResolvedValue({ data: idle, error: null });
  stockWork.mockResolvedValue([{ kind: "send" }]);
  expect((await POST(signed())).status).toBe(200);
  expect(stockWork).toHaveBeenCalledOnce();
  expect(jobs.stock_email).toHaveBeenCalledOnce();
});

it.each([
  ["a ready notice is due", { data: true, error: null }],
  ["the notice probe fails", { data: null, error: { message: "unavailable" } }],
] as const)("runs every job on an otherwise idle signed run when %s", async (_description, result) => {
  atMinute(30);
  probe.mockResolvedValue({ data: idle, error: null });
  pickupDue.mockResolvedValue(result);
  expect((await POST(signed())).status).toBe(200);
  expect(jobs.pickup_ready).toHaveBeenCalledOnce();
});

it.each([
  ["a weekly report is due", { data: true, error: null }],
  ["the weekly probe fails", { data: null, error: { message: "unavailable" } }],
] as const)("runs every job on an otherwise idle signed run when %s", async (_description, result) => {
  atMinute(30);
  probe.mockResolvedValue({ data: idle, error: null });
  weeklyDue.mockResolvedValue(result);
  expect((await POST(signed())).status).toBe(200);
  expect(jobs.weekly_report).toHaveBeenCalledOnce();
});

it("preserves the unhealthy mail status on an otherwise idle signed run", async () => {
  atMinute(30);
  probe.mockResolvedValue({ data: idle, error: null });
  mailConfigured.mockReturnValue(false);
  const response = await POST(new NextRequest("https://test/api/cron/recover", {
    method: "POST", headers: { "x-recover-signature": "fixture" },
  }));
  expect((await response.json()).tickets.errors).toBe(1);
  expect(drain).not.toHaveBeenCalled();
  expect(insert).not.toHaveBeenCalled();
});

it.each([
  ["one flag is due", { data: { ...idle, ticket_expiry: true }, error: null }],
  ["the RPC fails", { data: null, error: { message: "unavailable" } }],
  ["a flag is missing", { data: { ...idle, stock: undefined }, error: null }],
] as const)("runs every job when %s", async (_description, result) => {
  atMinute(30);
  probe.mockResolvedValue(result);
  await POST(signed());
  expect(rpc).toHaveBeenCalledExactlyOnceWith("recovery_work_due_v1");
  expect(probe.mock.invocationCallOrder[0]).toBeLessThan(drain.mock.invocationCallOrder[0]);
  expect(drain).toHaveBeenCalledOnce();
  Object.values(jobs).forEach(job => expect(job).toHaveBeenCalledOnce());
});
it.each([
  ["the first run of the hour", () => { atMinute(2); return POST(signed()); }],
  ["Vercel's daily cron", () => { atMinute(30); return GET(request("Bearer cron-test-secret")); }],
] as const)("runs every job without probing on %s", async (_description, call) => {
  probe.mockResolvedValue({ data: idle, error: null });
  await call();
  expect(rpc).not.toHaveBeenCalledWith("recovery_work_due_v1");
  expect(drain).toHaveBeenCalledOnce();
  Object.values(jobs).forEach(job => expect(job).toHaveBeenCalledOnce());
});
it("finding 5: drains ticket emails alongside the jobs, with its own deadline, before answering", async () => {
  let finished = false;
  drain.mockImplementation(() => new Promise(done => setTimeout(() => { finished = true; done(drained); }, 20)));
  const started = Date.now();
  expect((await GET(request("Bearer cron-test-secret"))).status).toBe(200);
  expect(finished).toBe(true);
  const [, , deadline] = drain.mock.calls[0];
  expect(deadline - started).toBeGreaterThanOrEqual(30_000);
  expect(deadline - started).toBeLessThanOrEqual(45_000);
  expect(drain.mock.invocationCallOrder[0]).toBeLessThan(jobs.stock.mock.invocationCallOrder[0]);
});
