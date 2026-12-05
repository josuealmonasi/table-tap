import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { navigate, observe, overlay, ready, SAMPLE_FLOOR, trackData } from "../../../scripts/browser-ready.mjs";
import { phaseTimings } from "../../../scripts/browser-jobs.mjs";

class FakePage extends EventEmitter {
  path = "http://localhost/dashboard/orders";
  skeleton = false;
  fonts = "loaded";
  text = "An explicit empty state";
  x = 0;
  dialog = false;
  content = true;
  url() { return this.path; }
  isClosed() { return false; }
  async evaluate(source: string | ((arg: string) => boolean), arg?: string) {
    const node = { tagName: "P", innerText: this.text,
      getBoundingClientRect: () => ({ x: this.x, y: 0, width: 300, height: 40 }) };
    const root = { innerText: this.text, querySelectorAll: (selector: string) => selector === "*" ? [node] : [] };
    return runInNewContext(typeof source === "string" ? source : `(${source.toString()})(${JSON.stringify(arg)})`, {
      document: { body: root, fonts: { status: this.fonts },
        querySelector: () => this.content ? root : null,
        querySelectorAll: () => this.skeleton ? [node] : [],
      },
      getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    });
  }
  locator() { return { count: async () => this.dialog ? 1 : 0, first: () => ({ isVisible: async () => this.dialog }) }; }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("waits for the actual content, resolved data, skeletons, fonts and stable geometry", async () => {
  const page = new FakePage();
  const pending = trackData(page);
  const request = { resourceType: () => "fetch" };
  page.emit("request", request);
  page.skeleton = true;
  page.fonts = "loading";
  page.content = false;
  let done = false;
  const work = ready(page, { url: page.url(), pending }).then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(500);
  expect(done).toBe(false);
  page.content = true;
  page.skeleton = false;
  page.fonts = "loaded";
  await vi.advanceTimersByTimeAsync(500);
  expect(done).toBe(false);
  page.emit("requestfinished", request);
  await vi.advanceTimersByTimeAsync(200);
  page.x = 30;
  await vi.advanceTimersByTimeAsync(200);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(300);
  await work;
  expect(done).toBe(true);
});

it("accepts rows or an explicit empty/error outcome without a character threshold", async () => {
  for (const text of ["One row", "No orders", "Could not load orders"]) {
    const page = new FakePage();
    page.text = text;
    const work = ready(page, { url: page.url() });
    await vi.advanceTimersByTimeAsync(400);
    await work;
  }
});

it("rejects a redirect and a readiness evaluation error", async () => {
  const page = new FakePage();
  await expect(ready(page, { url: "http://localhost/dashboard/bills" })).rejects.toThrow("unexpected route");
  vi.spyOn(page, "evaluate").mockRejectedValue(new Error("evaluation broke"));
  await expect(ready(page)).rejects.toThrow("evaluation broke");
});

it("fails unresolved data instead of auditing the page shell", async () => {
  const page = new FakePage();
  page.content = false;
  const result = expect(ready(page, { url: page.url(), timeout: 500 })).rejects.toThrow("did not become ready");
  await vi.advanceTimersByTimeAsync(600);
  await result;
});

it("names the requests still in flight when readiness times out, with the same rules", async () => {
  const page = new FakePage();
  const pending = trackData(page);
  const poll = { resourceType: () => "fetch", method: () => "GET", url: () => "http://localhost/api/table-membership?restaurantId=r" };
  page.emit("request", poll);
  page.emit("request", { resourceType: () => "image", method: () => "GET", url: () => "http://localhost/logo.png" });
  const result = expect(ready(page, { url: page.url(), pending, timeout: 500 }))
    .rejects.toThrow("page state did not become ready in 500ms (in flight: GET http://localhost/api/table-membership?restaurantId=r)");
  await vi.advanceTimersByTimeAsync(600);
  await result;
  // Nothing tracked in flight says so; an untracked visit adds nothing.
  page.emit("requestfinished", poll);
  page.content = false;
  const quiet = expect(ready(page, { url: page.url(), pending, timeout: 500 })).rejects.toThrow(/ready in 500ms \(nothing in flight\) \[no page root\]$/);
  await vi.advanceTimersByTimeAsync(600);
  await quiet;
  const bare = expect(ready(page, { url: page.url(), timeout: 500 })).rejects.toThrow(/did not become ready in 500ms \[no page root\]$/);
  await vi.advanceTimersByTimeAsync(600);
  await bare;
});

it("leaves a failed navigation to the pool retry policy", async () => {
  const goto = vi.fn().mockRejectedValue(new Error("navigation refused"));
  await expect(navigate({ goto }, "http://localhost/login", phaseTimings().phase, new Set())).rejects.toThrow("navigation refused");
  expect(goto).toHaveBeenCalledTimes(1);
});

it("waits for overlays to open and close, and observes a legitimate no-op for its full window", async () => {
  const page = new FakePage();
  let complete = false;
  const opening = overlay(page).then(() => { complete = true; });
  await vi.advanceTimersByTimeAsync(200);
  expect(complete).toBe(false);
  page.dialog = true;
  await vi.advanceTimersByTimeAsync(100);
  await opening;
  const closing = overlay(page, "[role=dialog]", false);
  page.dialog = false;
  await vi.advanceTimersByTimeAsync(100);
  await closing;
  const start = Date.now();
  const nothing = overlay(page, "[role=dialog]", true, 700, false);
  await vi.advanceTimersByTimeAsync(700);
  expect(await nothing).toBe(false);
  expect(Date.now() - start).toBe(700);
});

it("bounds a readiness sample whose page evaluation never settles", async () => {
  const page = new FakePage();
  vi.spyOn(page, "evaluate").mockImplementation(() => new Promise(() => {}));
  const result = expect(ready(page, { timeout: 20 })).rejects.toThrow(`readiness sample timed out after ${SAMPLE_FLOOR}ms`);
  await vi.advanceTimersByTimeAsync(SAMPLE_FLOOR + 1);
  await result;
  // A window that may end empty still does not read a hung page as "no dialog".
  vi.spyOn(page, "locator").mockReturnValue({ count: () => new Promise(() => {}) } as never);
  const optional = expect(overlay(page, "[role=dialog]", true, 700, false)).rejects.toThrow("readiness sample timed out");
  await vi.advanceTimersByTimeAsync(SAMPLE_FLOOR + 1);
  await optional;
});

// CI, 2026-11-25/26 (#752, #760, #764): 1280px kitchen and 360px cashier on
// /dashboard/orders failed with «readiness sample timed out after 6ms». The
// last sample of a 1.5 s dialog window got only the 6 ms left of it.
it("lets the last sample of a window answer instead of racing what is left of it", async () => {
  const page = new FakePage();
  // A busy page: every check takes 50 ms. Samples start at 0, 150, … 600,
  // and the one at 600 has 40 ms of a 640 ms window left.
  const slow = <T,>(value: () => T) => new Promise<T>(resolve => setTimeout(() => resolve(value()), 50));
  vi.spyOn(page, "locator").mockReturnValue({
    count: () => slow(() => page.dialog ? 1 : 0), first: () => ({ isVisible: () => slow(() => page.dialog) }),
  } as never);
  const start = Date.now();
  const nothing = overlay(page, "[role=dialog]", true, 640, false);
  await vi.advanceTimersByTimeAsync(800);
  expect(await nothing).toBe(false);
  expect(Date.now() - start).toBeGreaterThanOrEqual(640);
  // A required window that ends unanswered says so as itself, not as a sample.
  const required = expect(overlay(page, "[role=dialog]", true, 640)).rejects.toThrow("did not become ready in 640ms");
  await vi.advanceTimersByTimeAsync(800);
  await required;
  // And a dialog that shows up during that last sample is seen.
  const late = overlay(page, "[role=dialog]", true, 640, false);
  await vi.advanceTimersByTimeAsync(610);
  page.dialog = true;
  await vi.advanceTimersByTimeAsync(200);
  expect(await late).toBe(true);
});

it("still fails a page that never stops changing", async () => {
  const page = new FakePage();
  // A label that changes on every sample: never two agreeing samples.
  vi.spyOn(page, "evaluate").mockImplementation(async () => ({ ready: true, signature: String(Math.random()) }));
  const result = expect(ready(page, { timeout: 1000 })).rejects.toThrow("page state did not become ready in 1000ms");
  await vi.advanceTimersByTimeAsync(1100);
  await result;
  const sampled = vi.fn(async () => false);
  const never = observe(page, sampled, { timeout: 1000, required: false });
  await vi.advanceTimersByTimeAsync(1100);
  expect(await never).toBe(false);
  expect(sampled.mock.calls.length).toBeGreaterThan(5);
});

// The staff page failed CI twice with "did not become ready (nothing in
// flight)": the error must say which check held it.
it("names what kept a page from being ready when it times out", async () => {
  const busy = new FakePage();
  busy.skeleton = true;
  const held = expect(ready(busy, { url: busy.url(), timeout: 1000 })).rejects.toThrow("[busy: p]");
  await vi.advanceTimersByTimeAsync(1100);
  await held;
  const empty = new FakePage();
  empty.text = "Cargando…";
  const loading = expect(ready(empty, { url: empty.url(), timeout: 1000 })).rejects.toThrow("[no content yet]");
  await vi.advanceTimersByTimeAsync(1100);
  await loading;
  const moving = new FakePage();
  vi.spyOn(moving, "evaluate").mockImplementation(async () => ({ ready: true, signature: String(Math.random()), why: [] }));
  const changing = expect(ready(moving, { timeout: 1000 })).rejects.toThrow("[page still changing]");
  await vi.advanceTimersByTimeAsync(1100);
  await changing;
});

it("forgets the last page's requests once the new page commits", async () => {
  // Turning back 0.7 s after a click had left the menu editor, the editor
  // was still loading: it fired another wave of reads as goto began, and the
  // navigation killed them without any finished or failed event. The count
  // stayed at 4, so /dashboard could never be ready again in that tab.
  const page = new FakePage();
  const main = {};
  Object.assign(page, { mainFrame: () => main });
  const pending = trackData(page);
  page.emit("request", { resourceType: () => "fetch" });
  const goto = vi.fn(async () => {
    page.emit("request", { resourceType: () => "fetch" }); // the dying page's next wave
    page.emit("framenavigated", main);                       // the new page commits
    return null;
  });
  Object.assign(page, { goto });
  const phase = async (_name: string, work: () => Promise<unknown>) => work();
  const work = navigate(page as never, page.url(), phase, pending);
  await vi.advanceTimersByTimeAsync(1000);
  await work;
  expect(pending.size).toBe(0);
  // A child frame navigating is not a new page; what the new page starts is waited for.
  const fresh = { resourceType: () => "fetch" };
  page.emit("request", fresh);
  page.emit("framenavigated", {});
  expect(pending.size).toBe(1);
  page.emit("requestfinished", fresh);
  expect(pending.size).toBe(0);
});
