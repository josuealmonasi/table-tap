import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recoverPickupReady, retryDelaySeconds, type ClaimedPickupNotice } from "../pickup-ready";
import { pickupReadyMail } from "../pickup-ready-mail";
import type { RecoveryContext } from "../job";

// Resend is the global fetch, mocked here: no test ever reaches the network,
// and every address is on a reserved domain.
const fetchMock = vi.fn();

const notice = (over: Partial<ClaimedPickupNotice> = {}): ClaimedPickupNotice => ({
  job_id: "job-1", restaurant_id: "rest-1", order_id: "11111111-1111-4111-8111-111111111111", lease_token: "lease-1",
  attempt: 1, idempotency_key: "pickup-ready-11111111-1111-4111-8111-111111111111", email: "ana@example.invalid",
  locale: null, restaurant_name: "Taquería Prueba", handoff_ref: "AC3DE", ...over,
});

function fakeDb(claimed: ClaimedPickupNotice[]) {
  const rpc = vi.fn<(name: string, args?: unknown) => Promise<{ data: unknown; error: null }>>(async name => {
    if (name === "claim_pickup_ready_jobs_v1") return { data: claimed, error: null };
    if (name === "finish_pickup_ready_job_v1") return { data: "ok", error: null };
    if (name === "purge_pickup_contacts_v1") return { data: 0, error: null };
    if (name === "purge_waitlist_v1") return { data: 0, error: null };
    throw new Error(`unexpected rpc ${name}`);
  });
  const q = { select: () => q, in: () => q, order: () => q,
    limit: async () => ({ data: [], count: 0, error: null }) };
  return { rpc, from: vi.fn(() => q) };
}

function run(claimed: ClaimedPickupNotice[]) {
  const db = fakeDb(claimed);
  const context = { db, client: {}, deadline: Date.now() + 10_000 } as unknown as RecoveryContext;
  return { db, result: recoverPickupReady(context) };
}
const finishes = (db: ReturnType<typeof fakeDb>) =>
  db.rpc.mock.calls.filter(([name]) => name === "finish_pickup_ready_job_v1").map(([, args]) => args);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("RESEND_API_KEY", "re_test_fixture");
  vi.stubEnv("RECEIPT_FROM_EMAIL", "avisos@example.invalid");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tabletap.test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  fetchMock.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("pickup ready worker", () => {
  it("sends once with the job's stable key and finishes it as sent", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "em_1" }), { status: 200 }));
    const { db, result } = run([notice()]);
    expect((await result).done).toBe(1);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers["Idempotency-Key"]).toBe("pickup-ready-11111111-1111-4111-8111-111111111111");
    const body = JSON.parse(init.body);
    expect(body.to).toEqual(["ana@example.invalid"]);
    expect(body.subject).toBe("Tu pedido AC3DE está listo para recoger");
    expect(body.text).toContain("https://tabletap.test/order/11111111-1111-4111-8111-111111111111");
    expect(finishes(db)).toEqual([{ p_job: "job-1", p_lease: "lease-1", p_outcome: "sent", p_retry_seconds: 60, p_error: null }]);
    expect(db.rpc).toHaveBeenCalledWith("purge_pickup_contacts_v1");
  });

  it("retries a refusal Resend reported (429) later, with backoff", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ name: "rate_limit_exceeded" }), { status: 429 }));
    const { db, result } = run([notice({ attempt: 3 })]);
    const outcome = await result;
    expect(outcome.done).toBe(0);
    expect(outcome.failed).toBe(0);
    expect(finishes(db)[0]).toMatchObject({ p_outcome: "retry", p_retry_seconds: 240, p_error: "failed 429 rate_limit_exceeded" });
  });

  it.each([
    ["a 5xx", () => fetchMock.mockResolvedValue(new Response("{}", { status: 503 }))],
    ["a dropped reply", () => fetchMock.mockRejectedValue(new TypeError("fetch failed"))],
  ])("treats %s as an unknown outcome: retried with the same key, never as a fresh send", async (_name, arrange) => {
    arrange();
    const { db, result } = run([notice()]);
    expect((await result).failed).toBe(1);
    expect(finishes(db)[0]).toMatchObject({ p_outcome: "unknown", p_error: "uncertain" });
  });

  it("fails a permanent refusal without retrying it", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ name: "validation_error" }), { status: 422 }));
    const { db, result } = run([notice()]);
    await result;
    expect(finishes(db)[0]).toMatchObject({ p_outcome: "failed", p_error: "failed 422 validation_error" });
  });

  it("claims nothing without a mail provider, so no attempt is spent, and still purges", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const { db, result } = run([notice()]);
    await result;
    expect(db.rpc).not.toHaveBeenCalledWith("claim_pickup_ready_jobs_v1", expect.anything());
    expect(db.rpc).toHaveBeenCalledWith("purge_pickup_contacts_v1");
    expect(db.rpc).toHaveBeenCalledWith("purge_waitlist_v1");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("backs off 1, 2, 4, 8, 16 minutes", () => {
    expect([1, 2, 3, 4, 5].map(retryDelaySeconds)).toEqual([60, 120, 240, 480, 960]);
  });
});

describe("pickup ready email", () => {
  it("speaks the customer's language, or the restaurant's", () => {
    const base = { ref: "AC3DE", restaurant: "Café <b>", link: "https://tabletap.test/order/x" };
    expect(pickupReadyMail({ ...base, locale: "en" }).subject).toBe("Your order AC3DE is ready for pickup");
    const es = pickupReadyMail({ ...base, locale: null });
    expect(es.subject).toBe("Tu pedido AC3DE está listo para recoger");
    expect(es.html).toContain("Café &lt;b&gt;");
    expect(es.html).not.toContain("<b>");
  });
});
