// @vitest-environment jsdom
import React, { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTableBill } from "@/hooks/useTableBill";
import { useSplit } from "@/hooks/useSplit";
import { BILL_POLL_MS, SPLIT_POLL_MS } from "@/lib/poll";
import { rememberSitting } from "@/lib/table-binding";

type Admission = Parameters<typeof useTableBill>[3];
let bill: ReturnType<typeof useTableBill>;
let split: ReturnType<typeof useSplit>;
let root: Root;
let finish: (response: Response) => void;
const fetchBill = vi.fn<typeof fetch>();
const reply = (party = 0) => Response.json({ orders: [], party });

function Probe({ admission, watching }: { admission?: Admission; watching?: boolean }) {
  bill = useTableBill("restaurant", "table", watching, admission);
  return null;
}

function BillAndSplit({ sessionId = "session" }: { sessionId?: string }) {
  bill = useTableBill("restaurant", "table", true);
  split = useSplit("restaurant", "table", sessionId, true, ["mine"], undefined, bill.splitPoll);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  fetchBill.mockReset().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetchBill);
  localStorage.clear();
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shares the Strict Mode mount read with focus and manual reloads", async () => {
  await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    bill.reload();
    root.render(<StrictMode><Probe watching /></StrictMode>);
  });
  expect(fetchBill).toHaveBeenCalledTimes(1);
  await act(async () => finish(reply()));
  expect(fetchBill).toHaveBeenCalledTimes(1);
  await act(async () => bill.reload());
  expect(fetchBill).toHaveBeenCalledTimes(2);
});

it("queues one fresh read with the latest sitting when admission changes during a read", async () => {
  await act(async () => root.render(<Probe admission={{ status: "pending", sessionId: "old" }} />));
  expect(String(fetchBill.mock.calls[0][0])).not.toContain("sessionId");

  rememberSitting("restaurant", "old", "table");
  await act(async () => root.render(<Probe admission={{ status: "approved", sessionId: "old", provisional: true }} />));
  rememberSitting("restaurant", "new", "table");
  await act(async () => root.render(<Probe admission={{ status: "approved", sessionId: "new" }} />));
  expect(fetchBill).toHaveBeenCalledTimes(1);

  await act(async () => finish(Response.json({}, { status: 403 })));
  expect(fetchBill).toHaveBeenCalledTimes(2);
  expect(String(fetchBill.mock.calls[1][0])).toContain("sessionId=new");
  await act(async () => finish(reply(2)));
  expect(bill.party).toBe(2);
  expect(fetchBill).toHaveBeenCalledTimes(2);
});

it("refreshes after an order placed while an unwatched bill is loading", async () => {
  await act(async () => root.render(<Probe />));
  await act(async () => bill.reloadAfterOrder());
  expect(fetchBill).toHaveBeenCalledTimes(1);
  await act(async () => finish(reply()));
  expect(fetchBill).toHaveBeenCalledTimes(2);
});

it("pauses a scheduled poll and resumes once when the tab returns", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  await act(async () => root.render(<Probe watching />));
  await act(async () => finish(reply()));
  visibility.mockReturnValue("hidden");
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await act(async () => { await vi.advanceTimersByTimeAsync(BILL_POLL_MS * 2); });
  expect(fetchBill).toHaveBeenCalledTimes(1);

  visibility.mockReturnValue("visible");
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  expect(fetchBill).toHaveBeenCalledTimes(2);
  await act(async () => finish(reply()));
  await act(async () => { await vi.advanceTimersByTimeAsync(BILL_POLL_MS); });
  expect(fetchBill).toHaveBeenCalledTimes(3);
});

it("alternates combined and split-only ticks and keeps the bill deadline when a split read is slow", async () => {
  const splitState = { split: null, diner: "member" };
  await act(async () => root.render(<BillAndSplit />));
  expect(fetchBill.mock.calls.map(([url]) => String(url))).toEqual([
    expect.stringMatching(/^\/api\/bill\?.*&splitSessionId=session&splitOwn=mine$/),
  ]);
  await act(async () => finish(Response.json({ orders: [], party: 2, splitState })));
  expect(split.ready).toBe(true);
  expect(bill.party).toBe(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(SPLIT_POLL_MS); });
  expect(String(fetchBill.mock.calls[1][0])).toMatch(/^\/api\/split\?sessionId=session.*&own=mine$/);
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); finish(Response.json(splitState)); });
  expect(fetchBill).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(BILL_POLL_MS - SPLIT_POLL_MS - 2_000); });
  expect(fetchBill).toHaveBeenCalledTimes(3);
  expect(String(fetchBill.mock.calls[2][0])).toContain("splitSessionId=session");
});

it("falls back to the separately scoped split read if the bill omits it", async () => {
  rememberSitting("restaurant", "old", "table");
  await act(async () => root.render(<BillAndSplit />));
  expect(String(fetchBill.mock.calls[0][0])).toContain("&sessionId=old&");
  await act(async () => finish(reply(3)));
  expect(bill.party).toBe(3);
  expect(String(fetchBill.mock.calls[1][0])).toMatch(/^\/api\/split\?sessionId=session/);
  await act(async () => finish(Response.json({ split: null, diner: "member" })));
  expect(split.ready).toBe(true);
  expect(split.diner).toBe("member");
});

it("ignores an in-flight split answer for a previous sitting", async () => {
  await act(async () => root.render(<BillAndSplit />));
  await act(async () => root.render(<BillAndSplit sessionId="next" />));
  await act(async () => finish(Response.json({ orders: [], splitState: { split: null, diner: "old" } })));
  expect(split.ready).toBe(false);
  expect(String(fetchBill.mock.calls[1][0])).toContain("splitSessionId=next");
  await act(async () => finish(Response.json({ orders: [], splitState: { split: null, diner: "new" } })));
  expect(split.diner).toBe("new");
});

it("keeps the start reference when an older empty split read precedes a skipped refresh", async () => {
  const empty = () => Response.json({ orders: [], splitState: { split: null, diner: "member" } });
  const start = () => Response.json({}, { status: 503 });
  await act(async () => root.render(<BillAndSplit />));
  await act(async () => finish(empty()));
  await act(async () => bill.reload());
  const finishOldBill = finish;
  fetchBill.mockResolvedValueOnce(start());
  let sent: Promise<void>;
  await act(async () => { sent = split.propose(2); });

  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => { finishOldBill(empty()); await sent; });
  visibility.mockReturnValue("visible");
  fetchBill.mockResolvedValueOnce(start()).mockResolvedValueOnce(empty());
  await act(async () => split.propose(2));
  fetchBill.mockResolvedValueOnce(start()).mockResolvedValueOnce(empty());
  await act(async () => split.propose(2));
  const refs = fetchBill.mock.calls.filter(([url]) => url === "/api/split/start")
    .map(([, options]) => JSON.parse(String(options?.body)).ref);
  expect(refs).toHaveLength(3);
  expect(refs[1]).toBe(refs[0]);
  expect(refs[2]).not.toBe(refs[1]);
});

it("keeps the last split unready while a stalled bill falls back to bounded split reads", async () => {
  const state = (revision: number, amountCents: number) => ({ diner: "member", split: {
    id: "split", modelVersion: 2, revision, slots: [{ shareNo: 0, amountCents }],
  } });
  await act(async () => root.render(<BillAndSplit />));
  await act(async () => finish(Response.json({ orders: [], splitState: state(1, 6000) })));
  expect(split.ready).toBe(true);

  await act(async () => bill.reload());
  const finishSlowBill = finish;
  await act(async () => { await vi.advanceTimersByTimeAsync(SPLIT_POLL_MS); });
  expect(String(fetchBill.mock.lastCall?.[0])).toMatch(/^\/api\/split\?/);
  const fallbackSignal = fetchBill.mock.lastCall?.[1]?.signal;
  expect(split.ready).toBe(false);
  expect(split.split?.slots?.[0].amountCents).toBe(6000);

  await act(async () => { await vi.advanceTimersByTimeAsync(SPLIT_POLL_MS); });
  expect(fallbackSignal?.aborted).toBe(true);
  expect(split.ready).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(SPLIT_POLL_MS); });
  expect(String(fetchBill.mock.lastCall?.[0])).toMatch(/^\/api\/split\?/);
  await act(async () => finish(Response.json(state(2, 4000))));
  await act(async () => finishSlowBill(Response.json({ orders: [], party: 3, splitState: state(1, 6000) })));
  expect(bill.party).toBe(3);
  expect(split.ready).toBe(true);
  expect(split.split?.slots?.[0].amountCents).toBe(4000);
});
