// ============================================================================
// TableTap — does every request actually work?
//
// What we already had checked the edges: `rls` who gets refused, `roles` who
// opens each screen, `invariants` that every route has a guard, `layout` that
// it can be read, `smoke` that the page paints. None called an endpoint with a
// legitimate request to see whether it does its job. This one does, on all 34.
//
// A 500 is never right. A specific refusal — 409 with no Stripe account, 400
// for missing data — is the route working, which is why `expect` is a list.
//
//   pnpm api
//
// Never against production. Every case does its job for real — the fixture
// plants tables, sittings, orders and payments, and the cases stamp cards,
// redeem rewards and open checkouts — and production is somebody's real
// accounting. `smoke:prod` and `roles:prod` read the deployed site instead.
// ============================================================================
import { join } from "node:path";
import { checkPaymentAllocations } from "./allocations-check.mjs";
import { setup, teardown } from "./api-fixtures.mjs";
import { cases } from "./api-cases.mjs";
import { beginSharedCase, inheritedChange, settleSharedCase } from "./run-fixtures.mjs";
import { refuseProduction, requireServer, retryFetch } from "./preflight.mjs";
import { DEV_URL } from "./dev-url.mjs";
import { apiInScope, reportScope } from "./gate-scope.mjs";

refuseProduction("api", "every case writes — it plants orders and payments, and stamps cards");
process.loadEnvFile(join(process.cwd(), ".env.development.local"));
const BASE = DEV_URL;

await requireServer(BASE);

let failed = 0;
let skippedForStripe = 0;
const ok = m => console.log(`    ok       ${m}`);
// A failure on a shared fixture also names the first case that changed it.
const bad = m => { failed++; console.log(`    BAD      ${m}${inheritedChange()}`); };

console.log("\nRequests — development\n");

await checkPaymentAllocations();
const fx = await setup(process.env, BASE);
// What one case leaves for the next: the coupon that gets created is the one
// later switched off and deleted.
const saved = {};
// A scoped run checks the routes a change can reach. Cases that hand each
// other state through `saved` run as one chain: half a chain fails for want
// of its other half, or leaves behind what the other half would have deleted.
const all = cases(fx);
const chained = c => Boolean(c.save) || [c.path, c.body].some(v => typeof v === "function" && v.length >= 2);
const inScope = new Map();
for (const c of all) {
  // Only the route matters here, and a printer's token is any string. A path
  // that cannot be worked out this early runs: skipping it would be a guess.
  try { inScope.set(c, apiInScope(typeof c.path === "function" ? await c.path(c.fixture ?? fx, {}) : c.path)); }
  catch { inScope.set(c, true); }
}
const chainInScope = all.some(c => chained(c) && inScope.get(c));
try {
  for (const c of all) {
    if (!(chained(c) ? chainInScope : inScope.get(c))) continue;

    // A case that only means something against Stripe's test mode, on a run
    // that has no Stripe key (GitHub without STRIPE_TEST_SECRET). Skipped by
    // name and counted, never passed: a check that cannot run is not a pass.
    if (c.needsStripe && process.env.GATE_NO_STRIPE === "1") {
      skippedForStripe++;
      console.log(`    skip     ${c.name} — skipped: no STRIPE_TEST_SECRET`);
      continue;
    }
    if (c.needsConnectWebhookSecret && !process.env.STRIPE_WEBHOOK_SECRET_CONNECT) {
      skippedForStripe++;
      console.log(`    skip     ${c.name} — skipped: STRIPE_WEBHOOK_SECRET_CONNECT is not set`);
      continue;
    }

    // Some refusals only exist on the far side of a switch. `/api/split/pay`
    // turns everybody away when the restaurant has no card reader, and no
    // seeded restaurant has one — so its case for "no such split" was being
    // answered "this restaurant cannot take cards", passed on the status code
    // alone, and had never once tested the thing it is named after.
    //
    // `arrange` puts the switch where the case needs it and hands back the
    // undo, which runs whatever the case does — including throwing.
    //
    // An arrange that throws — a request it makes dying with the dev server's
    // worker, a fixture row that will not insert — is this case failing, not
    // the whole run: it used to crash the gate on case nine, and every case
    // after it went unchecked while the output read like one broken route.
    const caseFx = c.fixture ?? fx;
    beginSharedCase();
    let restore = null;
    if (c.arrange) {
      try {
        restore = await c.arrange(caseFx);
      } catch (e) {
        bad(`${c.name} — could not set the case up: ${e.message}`);
        continue;
      }
    }

    // `continue` runs a `finally` on its way out, which is what makes this
    // safe: every way this loop body ends — a refusal, a bad status, a thrown
    // request — puts the switch back before the next case runs.
    try {
    let res, text;
    try {
      // A path may be a function for the same reason a body may: some of what
      // a case has to address is only known once the fixture exists — a
      // printer's token, the id of the job it was handed.
      const path = typeof c.path === "function" ? await c.path(caseFx, saved) : c.path;
      const body = typeof c.body === "function" ? await c.body(caseFx, saved) : c.body;
      const customHeaders = typeof c.headers === "function" ? await c.headers(caseFx) : c.headers ?? {};
      const headers = { "Content-Type": "application/json", ...customHeaders };
      if (c.as !== "diner") headers.cookie = caseFx.who[c.as];
      else if (!("cookie" in customHeaders)) headers.cookie = await caseFx.phoneMembers.cookieFor(path, body);
      res = await retryFetch(
        BASE + path,
        {
          method: c.method,
          headers,
          body:
            c.body === undefined
              ? undefined
              : c.rawBody ? body : JSON.stringify(body),
        },
        BASE,
      );
      text = await res.text();
    } catch (e) {
      bad(`${c.name} — no answer: ${e.message}`);
      continue;
    }

    if (!c.expect.includes(res.status)) {
      // Some routes depend on something not yet subscribed to. It is reported on
      // every run without failing the check: a test that is always red over
      // something the code cannot fix is a test people ignore, and then it hides
      // the ones that matter.
      if (c.known) {
        console.log(`    –        ${c.name} — ${c.known} (${res.status})`);
        continue;
      }
      bad(`${c.name} — ${res.status}, expected ${c.expect.join("/")}  ${text.slice(0, 90)}`);
      continue;
    }

    // A refusal has to be the RIGHT refusal.
    //
    // Several routes answer 409 for more than one reason, so a case that only
    // checks the status can be satisfied by a refusal it never meant to test.
    // Three of `/api/split/pay`'s own cases were: "no such split" and "a share
    // already paid" both passed while being handed "this restaurant cannot
    // take cards", because that is a 409 too. Matching the sentence is what
    // tells them apart.
    if (c.expectError) {
      let message = "";
      try { message = JSON.parse(text).error ?? ""; } catch { message = text; }
      if (!c.expectError.test(message)) {
        bad(`${c.name} — ${res.status} with the wrong refusal: ${JSON.stringify(message.slice(0, 70))}`);
        continue;
      }
    }

    // What the route DID, whatever it answered.
    //
    // `check` below only runs on a 200, which is right for reading a body but
    // useless for a refusal: a case asserting that a failed charge gives a
    // coupon use back expects 500, so its check never ran and the assertion
    // was decorative. This one runs for any status the case allows.
    if (c.effect) {
      const verdict = await c.effect(caseFx, res.status);
      if (verdict !== true) {
        bad(`${c.name} — ${res.status}, and ${verdict}`);
        continue;
      }
    }

    // The right status with the wrong body is still a failure: that is how an
    // endpoint returning 200 and `saved: 0` got through.
    if (c.check && res.status === 200) {
      let data;
      try { data = JSON.parse(text); } catch { data = {}; }
      // The fixture goes with it, so a case can check what the route DID and
      // not only what it said: a write-off answers `{ ok: true }` either way,
      // and what matters is the state it left the orders in.
      const verdict = await c.check(data, caseFx, { response: res, text });
      if (verdict !== true) {
        bad(`${c.name} — answered 200 but ${verdict}`);
        continue;
      }
    }
    // Same idea for a route that does not answer JSON: the QR is an image, and
    // an empty 200 there is a camera pointed at nothing.
    if (c.checkText && res.status === 200) {
      const verdict = c.checkText(text);
      if (verdict !== true) {
        bad(`${c.name} — answered 200 but ${verdict}`);
        continue;
      }
    }
    if (c.save && res.status === 200) {
      try { Object.assign(saved, c.save(JSON.parse(text))); } catch { /* no body */ }
    }
    ok(`${c.name}${c.expect.length > 1 ? ` (${res.status})` : ""}`);
    } finally {
      if (restore) await restore();
      // After the undo: a shared row this case left different is its doing.
      await settleSharedCase(c.name);
    }
  }
} finally {
  await teardown(fx);
}

reportScope("api");
if (skippedForStripe) console.log(`\n  ${skippedForStripe} case(s) skipped: no STRIPE_TEST_SECRET or webhook secret — they did not run, so they did not pass.`);
console.log(failed === 0 ? "\nEvery request answers.\n" : `\n${failed} PROBLEM(S).\n`);
process.exit(failed === 0 ? 0 : 1);
