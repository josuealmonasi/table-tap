import { expect, it, vi } from "vitest";
import { recoverProduction, RECOVERY_URL } from "../../../scripts/recover-production.mjs";

const env = { ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture-request-token",
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.actions.githubusercontent.com/fixture?api-version=2" };
const jobs = Object.fromEntries(["stock", "refunds", "fees", "subscriptions", "disputes", "accounting", "price_notices", "daily_digest", "weekly_report", "checkouts"]
  .map(name => [name, { failed: 0, pending: 0 }]));
const tickets = { claimed: 2, sent: 1, retrying: 1, failed: 0, released: 0, errors: 0, expired: 0 };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

it("accepts a skipped backup after the endpoint confirms primary health", async () => {
  const send = vi.fn().mockResolvedValueOnce(response({ value: "fixture-identity" }))
    .mockResolvedValueOnce(response({ skipped: "database_healthy", scheduler: { ok: true } }));
  await expect(recoverProduction(env, send)).resolves.toBeUndefined();
});

it("requests an exact-audience identity then calls only the protected production endpoint", async () => {
  const send = vi.fn().mockResolvedValueOnce(response({ value: "fixture-identity" })).mockResolvedValueOnce(response({ jobs, tickets }));
  await recoverProduction(env, send);
  expect(send).toHaveBeenCalledTimes(2);
  const [url, identity] = send.mock.calls[0];
  expect(url.searchParams.get("audience")).toBe(RECOVERY_URL);
  expect(identity).toMatchObject({ headers: { authorization: "Bearer fixture-request-token" }, redirect: "error" });
  expect(send.mock.calls[1]).toMatchObject([RECOVERY_URL, {
    headers: { authorization: "Bearer fixture-identity" }, redirect: "error",
  }]);
});

it.each([{}, { ...env, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" },
  { ...env, ACTIONS_ID_TOKEN_REQUEST_URL: "http://pipelines.actions.githubusercontent.com/id" },
  { ...env, ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.githubusercontent.com.attacker.example/id" },
  { ...env, ACTIONS_ID_TOKEN_REQUEST_URL: "https://user:fake@pipelines.actions.githubusercontent.com/id" },
])("does not send credentials without the real GitHub identity provider (%j)", async value => {
  const send = vi.fn();
  await expect(recoverProduction(value, send)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it.each([response({}, 503), response({ value: "" }), new Response("not json")])(
  "does not call recovery when an identity cannot be issued", async result => {
    const send = vi.fn().mockResolvedValueOnce(result);
    await expect(recoverProduction(env, send)).rejects.toThrow("could not issue");
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it.each([response({}, 401), response({}, 503), response({}), response({ jobs: { ...jobs, fees: { failed: 1, pending: null } }, tickets }),
  // Audit of #648: the ticket drain is part of the answer, and its failures fail the job.
  response({ jobs }), response({ jobs, tickets: null }), response({ jobs, tickets: { ...tickets, failed: 1 } }),
  response({ jobs, tickets: { ...tickets, expired: 1 } }), response({ jobs, tickets: { ...tickets, errors: 1 } }),
  response({ jobs, tickets: { ...tickets, sent: "2" } })])(
  "fails visibly when recovery is refused or a queue cannot be observed", async result => {
    const send = vi.fn().mockResolvedValueOnce(response({ value: "fixture-identity" })).mockResolvedValueOnce(result);
    await expect(recoverProduction(env, send)).rejects.toThrow();
  },
);

it("fails when the accounting purge fails or is missing", async () => {
  for (const accounting of [{ failed: 1, pending: 0 }, undefined]) {
    const send = vi.fn().mockResolvedValueOnce(response({ value: "fixture-identity" }))
      .mockResolvedValueOnce(response({ jobs: { ...jobs, accounting } }));
    await expect(recoverProduction(env, send)).rejects.toThrow("unfinished checks");
  }
});

it("fails when price notices fail or are missing", async () => {
  for (const price_notices of [{ failed: 1, pending: 0 }, undefined]) {
    const send = vi.fn().mockResolvedValueOnce(response({ value: "fixture-identity" }))
      .mockResolvedValueOnce(response({ jobs: { ...jobs, price_notices } }));
    await expect(recoverProduction(env, send)).rejects.toThrow("unfinished checks");
  }
});

it.each([{ failed: 1, pending: 0 }, undefined])("fails when checkout recovery fails or is missing (%j)", async checkouts => {
  const send = vi.fn().mockResolvedValueOnce(response({ value: "fixture-identity" }))
    .mockResolvedValueOnce(response({ jobs: { ...jobs, checkouts }, tickets }));
  await expect(recoverProduction(env, send)).rejects.toThrow("unfinished checks");
});

it.each([0, 1])("logs the current review count and preserves the failure outcome (failed: %i)", async failed => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const send = vi.fn().mockResolvedValueOnce(response({ value: "fixture-identity" }))
    .mockResolvedValueOnce(response({
      jobs: {
        ...jobs,
        refunds: { failed, pending: failed, needs_review: 2 },
        checkouts: { failed: 0, pending: 0, needs_review: 1 },
      },
      tickets,
    }));
  try {
    const run = recoverProduction(env, send);
    if (failed) await expect(run).rejects.toThrow("unfinished checks");
    else await expect(run).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledExactlyOnceWith("Production recovery has 3 rows awaiting review (needs_review).");
  } finally {
    log.mockRestore();
  }
});
