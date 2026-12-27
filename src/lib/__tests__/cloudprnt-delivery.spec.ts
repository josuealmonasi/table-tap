import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { A, B, TOKEN, database, job, state } from "./cloudprnt-fixture";
import { readFileSync } from "node:fs";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "printer", isRateLimited: async () => false }));
vi.mock("@/lib/ticket", () => ({ kitchenTicket: (order: { id: string }) => order.id }));
vi.mock("@/lib/api-guard", () => ({ actingStaff: async () => ({ role: "owner", restaurantId: "r1" }) }));
vi.mock("@/lib/api-error", () => ({ apiError: async (_key: string, status: number) => new NextResponse(null, { status }) }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
const { GET, POST, DELETE } = await import("@/app/api/print/cloudprnt/[token]/route");
const { POST: reprint } = await import("@/app/api/orders/print/route");
const ctx = { params: Promise.resolve({ token: TOKEN }) };
const request = (query = "") => new NextRequest(`http://localhost/api/print/cloudprnt/${TOKEN}${query}`);
const fetchCopy = (token: string) => GET(request(`?token=${token}`), ctx);
const confirm = (token: string, code = "OK") => DELETE(request(`?token=${token}&code=${encodeURIComponent(code)}`), ctx);
const failCopy = async (token: string) => {
  expect((await fetchCopy(token)).status).toBe(200);
  expect((await confirm(token, "520 Paper Empty")).status).toBe(200);
};
const queueCopy = () => reprint(new NextRequest("http://localhost/api/orders/print", {
  method: "POST", body: JSON.stringify({ orderId: `order-${A}`, to: "kitchen" }),
}));
beforeEach(() => {
  state.jobs = [job(A), job(B)]; state.failWrite = false; state.beforeClaim = null;
});

describe("a cancelled order never reaches the kitchen printer (sweep 4, finding 4)", () => {
  it("reports a cancelled kitchen reprint as unqueued and keeps its existing delivery generation", async () => {
    state.jobs[0].order_status = "cancelled";
    expect(await (await queueCopy()).json()).toEqual({ queued: false });
    expect(state.jobs[0].delivery_token).toBe(A);
  });
  it("is skipped by the queue, which goes on to the next ticket", async () => {
    state.jobs[0].order_status = "cancelled";
    expect((await (await POST(request(), ctx)).json()).jobToken).toBe(B);
  });
  it("is refused when it was cancelled after the printer was told", async () => {
    const advertised = (await (await POST(request(), ctx)).json()).jobToken;
    state.jobs[0].order_status = "cancelled";
    expect((await fetchCopy(advertised)).status).toBe(404);
    expect(state.jobs[0].claimed_at).toBeNull();
  });
  it("is refused when the cancellation lands while the ticket is being read", async () => {
    state.beforeClaim = () => { state.jobs[0].order_status = "cancelled"; };
    expect((await fetchCopy(A)).status).toBe(404);
    expect(state.jobs[0].claimed_at).toBeNull();
  });
});

describe("an unpaid card checkout never reaches the kitchen printer", () => {
  beforeEach(() => { state.jobs[0].order_status = "pending_payment"; });
  it("is not queued by a reprint", async () => {
    expect(await (await queueCopy()).json()).toEqual({ queued: false });
    expect(state.jobs[0].delivery_token).toBe(A);
  });
  it("is neither offered nor handed over, and prints once paid", async () => {
    expect((await (await POST(request(), ctx)).json()).jobToken).toBe(B);
    expect((await fetchCopy(A)).status).toBe(404);
    state.jobs[0].order_status = "received";
    expect((await fetchCopy(A)).status).toBe(200);
  });
});

describe("CloudPRNT delivery identity", () => {
  it("fetches exactly the advertised delivery, even when another job is older", async () => {
    expect(await (await fetchCopy(B)).text()).toBe(`order-${B}`);
    expect(state.jobs[0].claimed_at).toBeNull();
    expect(state.jobs[1].claimed_at).not.toBeNull();
  });
  it("does not hand printer two the next ticket after printer one closes their advertised copy", async () => {
    const first = await (await POST(request(), ctx)).json();
    const second = await (await POST(request(), ctx)).json();
    expect(first.jobToken).toBe(second.jobToken);
    expect((await fetchCopy(first.jobToken)).status).toBe(200);
    expect((await confirm(first.jobToken)).status).toBe(200);
    expect((await fetchCopy(second.jobToken)).status).toBe(404);
    expect((await confirm(second.jobToken)).status).toBe(200);
    expect(state.jobs[1].claimed_at).toBeNull();
    expect(state.jobs[1].printed_at).toBeNull();
  });
  it.each(["", "?token=bad", `?token=${"00000000-0000-4000-8000-000000000099"}`])(
    "never falls back to a pending job for GET or DELETE %s", async query => {
      expect((await GET(request(query), ctx)).status).toBe(404);
      await DELETE(request(query), ctx);
      expect(state.jobs.every(row => row.claimed_at === null && row.printed_at === null)).toBe(true);
    },
  );
  it.each(["", "?token=bad"])("never closes a fetched pending job on a tokenless confirmation %s", async query => {
    await fetchCopy(A);
    expect((await DELETE(request(query), ctx)).status).toBe(200);
    expect(state.jobs[0].printed_at).toBeNull();
  });
  it("keeps repeated GETs on the same copy and repeated confirmations off the next ticket", async () => {
    expect(await (await fetchCopy(B)).text()).toBe(await (await fetchCopy(B)).text());
    await confirm(B); await confirm(B);
    expect(state.jobs[0].printed_at).toBeNull();
    expect(state.jobs[1].printed_at).not.toBeNull();
  });
  it("issues a fresh generation on every reprint and ignores an old copy's confirmation", async () => {
    await fetchCopy(A);
    expect((await queueCopy()).status).toBe(200);
    const next = state.jobs[0].delivery_token;
    expect(next).not.toBe(A);
    // The new copy can already be in another printer when the old one confirms.
    expect((await fetchCopy(next)).status).toBe(200);
    await confirm(A);
    expect(state.jobs[0].printed_at).toBeNull();
    expect((await fetchCopy(A)).status).toBe(404);
    await confirm(next);
    expect(state.jobs[0].printed_at).not.toBeNull();
    await queueCopy();
    expect(state.jobs[0].delivery_token).not.toBe(next);
  });
  it("advertises the delivery token instead of the stable queue row id", async () => {
    state.jobs[0].delivery_token = B;
    const advertised = await (await POST(request(), ctx)).json();
    expect(advertised.jobToken).toBe(B);
  });
  it("does not close an advertised delivery before GET hands it over", async () => {
    await confirm(A);
    expect(state.jobs[0].printed_at).toBeNull();
  });
  it("does not claim or hand out a copy superseded during GET", async () => {
    state.beforeClaim = () => { state.jobs[0].delivery_token = B; };
    expect((await fetchCopy(A)).status).toBe(404);
    expect(state.jobs[0].claimed_at).toBeNull();
  });
  it("does not hand out paper when recording its delivery fails", async () => {
    state.failWrite = true;
    expect((await fetchCopy(A)).status).toBe(500);
    expect(state.jobs[0].claimed_at).toBeNull();
  });
  it("never reads or closes a delivery in another restaurant", async () => {
    state.jobs[1].restaurant_id = "r2";
    expect((await fetchCopy(B)).status).toBe(404);
    await confirm(B);
    expect(state.jobs[1].printed_at).toBeNull();
  });
  it.each(["520 Paper Empty", "500", "bad"])("keeps a failed delivery queued (%s)", async code => {
    await fetchCopy(A);
    await confirm(A, code);
    expect(state.jobs[0].printed_at).toBeNull();
    expect((await fetchCopy(A)).status).toBe(200);
  });
  it.each(["OK", "200 OK", "204", ""])("closes only the fetched copy on success (%s)", async code => {
    await fetchCopy(A);
    await DELETE(request(`?token=${A}${code ? `&code=${encodeURIComponent(code)}` : ""}`), ctx);
    expect(state.jobs[0].printed_at).not.toBeNull();
    expect(state.jobs[1].printed_at).toBeNull();
  });
  it("returns 500 when the confirmation write fails", async () => {
    await fetchCopy(A); state.failWrite = true;
    expect((await confirm(A)).status).toBe(500);
    expect(state.jobs[0].printed_at).toBeNull();
  });
});

describe("two printers on one link", () => {
  const [ONE, TWO] = ["00:11:62:aa:bb:01", "00:11:62:aa:bb:02"];
  const poll = async (mac: string) => (await (await POST(new NextRequest(`http://localhost/api/print/cloudprnt/${TOKEN}`,
    { method: "POST", body: JSON.stringify({ printerMAC: mac }) }), ctx)).json()).jobToken;
  const take = async (token: string, mac: string) => (await GET(request(`?token=${token}&mac=${mac}`), ctx)).status;
  const say = (token: string, mac: string, code: string) =>
    DELETE(request(`?token=${token}&mac=${mac}&code=${encodeURIComponent(code)}`), ctx);
  beforeEach(() => { state.jobs[1].created_at = "2026-10-21T00:00:01Z"; });

  it("prints one ticket once when both were told about it, and gives the other the next", async () => {
    expect([await poll(ONE), await poll(TWO)]).toEqual([A, A]);
    expect([await take(A, ONE), await take(A, TWO)]).toEqual([200, 404]);
    // Turned away, it reports an error: that must not free the ticket being printed.
    await say(A, TWO, "404");
    expect(state.jobs[0].consecutive_failures).toBe(0);
    expect(await poll(TWO)).toBe(B);
    expect(await poll(ONE)).toBe(A);
    await say(A, ONE, "OK");
    expect(state.jobs[0].printed_at).not.toBeNull();
  });
  it("lets the same printer fetch its copy again, however it writes its address", async () => {
    expect(await take(A, ONE)).toBe(200);
    expect(await take(A, "00116 2AABB01".replace(" ", ""))).toBe(200);
  });
  it("frees a ticket its printer could not print", async () => {
    await take(A, ONE);
    await say(A, ONE, "520 Paper Empty");
    expect(await poll(TWO)).toBe(A);
    expect(await take(A, TWO)).toBe(200);
  });
  it("frees a ticket whose printer went quiet", async () => {
    await take(A, ONE);
    state.jobs[0].claimed_at = new Date(Date.now() - 121_000).toISOString();
    expect(await poll(TWO)).toBe(A);
    expect(await take(A, TWO)).toBe(200);
  });
});

describe("CloudPRNT queue rotation", () => {
  const poll = async () => (await POST(request(), ctx)).json();
  it("moves the ticket behind newer work on the third failure and advertises it again afterward", async () => {
    state.jobs[1].created_at = "2026-10-21T00:00:01Z";
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect((await poll()).jobToken).toBe(A);
      await failCopy(A);
      expect(state.jobs[0].consecutive_failures).toBe(attempt);
    }
    expect(state.jobs[0].printed_at).toBeNull();
    expect((await poll()).jobToken).toBe(B);
    expect((await fetchCopy(B)).status).toBe(200);
    await confirm(B);
    expect((await poll()).jobToken).toBe(A);
  });

  it("ignores a failure before GET and repeated failure confirmations for the same fetch", async () => {
    await confirm(A, "500");
    expect(state.jobs[0].consecutive_failures).toBe(0);
    await failCopy(A);
    await Promise.all([confirm(A, "500"), confirm(A, "500")]);
    expect(state.jobs[0].consecutive_failures).toBe(1);
    expect((await poll()).jobToken).toBe(A);
  });

  it("accepts success after a failure and ignores failures for a printed copy", async () => {
    await failCopy(A);
    await confirm(A);
    await confirm(A, "500");
    expect(state.jobs[0].printed_at).not.toBeNull();
    expect(state.jobs[0].consecutive_failures).toBe(0);
    expect((await poll()).jobToken).toBe(B);
  });

  it("resets the failure streak on reprint and ignores a failure for the old copy", async () => {
    await failCopy(A);
    await failCopy(A);
    expect((await queueCopy()).status).toBe(200);
    const next = state.jobs[0].delivery_token;
    expect((await fetchCopy(next)).status).toBe(200);
    await confirm(A, "500");
    expect(state.jobs[0].consecutive_failures).toBe(0);
    await confirm(next, "500");
    expect(state.jobs[0].consecutive_failures).toBe(1);
  });

  it("does not count a failure against another restaurant's fetched ticket", async () => {
    state.jobs[1].restaurant_id = "r2";
    state.jobs[1].claimed_at = new Date().toISOString();
    await confirm(B, "500");
    expect(state.jobs[1].consecutive_failures).toBe(0);
  });

  it("returns 500 when it cannot record a failure so the printer can confirm again", async () => {
    await fetchCopy(A);
    state.failWrite = true;
    expect((await confirm(A, "500")).status).toBe(500);
    state.failWrite = false;
    expect((await confirm(A, "500")).status).toBe(200);
    expect(state.jobs[0].consecutive_failures).toBe(1);
  });
});

const read = (file: string) => readFileSync(file, "utf8");

it("a printer's allowance is its own: counted per restaurant after the token is verified", () => {
  const route = read("src/app/api/print/cloudprnt/[token]/route.ts");
  expect(route).toContain("cloudprnt:${use}:${printer.restaurantId}");
  expect(route).toContain('printerFor((await ctx.params).token, "confirm")');
  expect(route).not.toMatch(/cloudprnt:\$\{clientKey/);
  expect(route.indexOf("printerForToken(token)")).toBeLessThan(route.indexOf("isRateLimited("));
});
