import { deadline } from "./browser-deadline.mjs";

/**
 * The least time a sample that has started is given to answer.
 *
 * The window decides when to stop STARTING samples, not how long a started one
 * may take. Each sample used to get only what was left of the window, so the
 * last one raced a timer of a few milliseconds: on the orders board — the
 * heaviest DOM the gates open — a dialog check for «completed sale return»
 * started with 6 ms (and once 31 ms) of a 1.5 s window left, took longer, and
 * threw «readiness sample timed out» instead of answering "no dialog". The
 * window was `required: false`, so that answer was the expected one and the
 * visit failed for nothing. A page that truly hangs still fails: a sample that
 * cannot answer in this long throws, whatever the window.
 */
export const SAMPLE_FLOOR = 2000;

/** Node-side polling: production's CSP forbids Playwright's waitForFunction. */
export async function observe(tab, sample, { timeout = 30000, interval = 100, required = true } = {}) {
  const until = Date.now() + timeout;
  do {
    if (tab.isClosed()) throw new Error("page closed before readiness");
    if (await deadline(Math.max(SAMPLE_FLOOR, until - Date.now()), sample, undefined, 5000, "readiness sample")) return true;
    await new Promise(resolve => setTimeout(resolve, interval));
  } while (Date.now() < until);
  if (required) throw new Error(`page state did not become ready in ${timeout}ms`);
  return false;
}

/** Listen before navigation; a quiet shell is not evidence that data resolved. */
export function trackData(tab) {
  const active = [];
  const start = request => {
    if (["document", "fetch", "xhr"].includes(request.resourceType())) active.push(request);
  };
  const end = request => {
    const index = active.indexOf(request);
    if (index !== -1) active.splice(index, 1);
  };
  tab.on("request", start);
  tab.on("requestfinished", end);
  tab.on("requestfailed", end);
  // A navigation abandons the last page's requests, and some are never
  // reported finished or failed. Turning back 0.7 s after a click had left
  // the menu editor, it fired another wave of reads as goto began; the count
  // stayed at 4 and /dashboard could never be ready again in that tab. When
  // the new page commits, nothing started before it is this page's data.
  const forget = () => { active.length = 0; };
  tab.on("framenavigated", frame => { if (frame === tab.mainFrame?.()) forget(); });
  return {
    get size() { return active.length; },
    /** What is still in flight, so a readiness failure names its culprit. */
    get urls() { return active.map(request => `${request.method?.() ?? "GET"} ${request.url?.() ?? "(unknown)"}`); },
    reset: forget,
  };
}

export function contentFor(url) {
  const path = new URL(url).pathname;
  // The admin's two-step page is a sign-in card, not a dashboard screen: it is
  // shown before the session is the admin, so there is no dashboard around it.
  if (path === "/dashboard/admin/mfa") return ".tt-login";
  if (path.startsWith("/dashboard")) return ".tt-dash";
  // The invoice request is a standalone card like sign-in, not a menu screen.
  if (/^\/r\/[^/]+\/factura$/.test(path)) return ".tt-landing";
  if (path.startsWith("/r/")) return ".tt-root";
  if (path.startsWith("/order/")) return ".tt-root, .tt-track";
  if (path === "/") return ".tt-landing";
  // Printed cards carry the code in the fragment (#c=), which never reaches
  // the server; old ?c= links are redirected to the same page.
  if (path === "/rewards") {
    const u = new URL(url);
    return u.hash.startsWith("#c=") || u.searchParams.has("c") ? ".tt-rewards" : ".tt-login";
  }
  if (["/terminos", "/terminos/saldo", "/privacidad"].includes(path)) return ".tt-legal";
  return ".tt-login";
}

const snapshot = selector => `(() => {
  const root = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : "document.body"};
  if (!root) return null;
  const visible = e => {
    const s = getComputedStyle(e), r = e.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && r.height > 0;
  };
  const label = e => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).join('.') : '');
  const busyNodes = [...document.querySelectorAll('[aria-busy="true"], .tt-skeleton')].filter(visible)
    .concat([...root.querySelectorAll('p, [role=status]')].filter(e => visible(e) && /^(loading|cargando)[.…\\s]*$/i.test(e.innerText.trim())));
  const busy = busyNodes.length > 0;
  const text = root.innerText.trim();
  // Rows, forms, static content and explicit empty/error text are all rendered
  // outcomes. Skeletons and in-flight data must be gone before any count.
  const content = text.length > 0 && !/^(loading|cargando)[.…\\s]*$/i.test(text);
  const images = [...document.body.querySelectorAll('img')].filter(i => visible(i) && (i.loading !== 'lazy' || i.getBoundingClientRect().top < innerHeight)).every(i => i.complete);
  const geometry = [...document.body.querySelectorAll('*')].filter(visible).map(e => {
    const r = e.getBoundingClientRect();
    return [e.tagName, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
  });
  const fonts = document.fonts.status === 'loaded';
  const why = [
    content ? null : 'no content yet',
    busy ? 'busy: ' + busyNodes.slice(0, 3).map(label).join(', ') : null,
    images ? null : 'images still loading',
    fonts ? null : 'fonts still loading',
  ].filter(Boolean);
  return { ready: content && !busy && images && fonts,
    signature: JSON.stringify([text, geometry]), why };
})()`;

/**
 * Wait for the page to stop changing.
 *
 * The bar used to be "more than 200 characters of text", which is a stand-in
 * for settled rather than a measure of it — and the front door walked straight
 * into it: /login has exactly 200 and /reset-password 174, so both real,
 * fully-rendered pages sat here for thirty seconds and were reported as
 * failures. Consecutive geometry samples that agree measure settled directly,
 * after data, skeletons, images and fonts have resolved.
 *
 * Polled from here rather than with `waitForFunction`: Playwright runs that
 * predicate through `eval` inside the page — a function too, not just a
 * string — and production's CSP forbids `eval`, so against the deployed site
 * every screen failed before it was measured. `evaluate` goes through the
 * DevTools protocol, which a CSP does not govern, and the page keeps the
 * policy it really ships with.
 *
 * @param {*} tab
 * @param {{ url?: string, pending?: { readonly size: number, readonly urls?: string[] }, timeout?: number, expect?: string }} [options]
 */
export async function ready(tab, { url, pending = new Set(), timeout = 30000, expect } = {}) {
  let previous;
  let stableSince = Date.now();
  // The last reason a sample was not ready, so a timeout says what held it.
  let why = "";
  try {
    await observe(tab, async () => {
      if (url) {
        const actual = new URL(tab.url());
        const planned = new URL(url);
        if (actual.origin !== planned.origin || actual.pathname !== planned.pathname || actual.search !== planned.search) {
          throw new Error(`unexpected route ${actual.pathname}${actual.search}; expected ${planned.pathname}${planned.search}`);
        }
      }
      // Navigation finishes before sampling. A destroyed page fails this visit
      // rather than standing in for a settled sample.
      const state = await tab.evaluate(snapshot(url ? contentFor(url) : undefined));
      const missing = !pending.size && state?.ready && expect
        && !(await tab.evaluate(text => document.body.innerText.includes(text), expect));
      if (!state?.ready || pending.size || missing) {
        why = !state ? "no page root" : !state.ready ? (state.why?.join("; ") || "not ready")
          : pending.size ? "requests in flight" : `"${expect}" not shown`;
        previous = undefined;
        stableSince = Date.now();
        return false;
      }
      if (state.signature !== previous) { stableSince = Date.now(); why = "page still changing"; }
      previous = state.signature;
      return Date.now() - stableSince >= 300;
    }, { timeout });
  } catch (error) {
    // "did not become ready" said nothing about why. Pedidos failed for days
    // because a 5 s poll kept one request in flight; name what still is.
    const named = withPending(error, pending);
    if (why && named instanceof Error && /did not become ready/.test(named.message)) named.message += ` [${why}]`;
    throw named;
  }
}

/** A timed-out readiness names the requests still in flight; other errors pass through. */
export function withPending(error, pending) {
  if (!(error instanceof Error) || !/did not become ready|readiness sample timed out/.test(error.message)) return error;
  // Only a tracker knows what is in flight; without one, say nothing.
  if (!pending || !("urls" in pending)) return error;
  const urls = pending.urls;
  error.message += urls.length ? ` (in flight: ${urls.join(", ")})` : " (nothing in flight)";
  return error;
}

export async function overlay(tab, selector = "[role=dialog]", open = true, timeout = 1500, required = true) {
  return observe(tab, async () => (await tab.locator(selector).count() > 0 && await tab.locator(selector).first().isVisible()) === open,
    { timeout, required });
}

/** A navigation whose connection failures can be retried once by the pool.
 *
 * The dev server drops mid-run and the network failure showed up as though the
 * screen were broken. A false red teaches people to ignore reds.
 */
export async function navigate(tab, url, phase, pending) {
  pending?.reset?.();
  await phase("navigation", async () => {
    const response = await tab.goto(url, { waitUntil: "load", timeout: 60000 });
    if (response && response.status() >= 400) throw new Error(`navigation returned HTTP ${response.status()}`);
  });
  await phase("readiness", () => ready(tab, { url, pending }));
}
