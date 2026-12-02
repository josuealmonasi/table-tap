// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTableMembership } from "@/hooks/useTableMembership";
import { MEMBER_POLL_MS } from "@/lib/poll";

const calls = vi.fn<typeof fetch>();
const phone = { id: "phone", tableId: "table", tableLabel: "3", createdAt: "2026-10-23" };
let root: Root;
let latest: ReturnType<typeof useTableMembership>;
function Probe({ table, restaurant }: { table: string | null; restaurant: string }): React.ReactNode {
  latest = useTableMembership(restaurant, table);
  return null;
}
const reply = (changes: Record<string, unknown> = {}) => Response.json({
  status: "approved", sessionId: "sitting", diner: "me", pass: "visit-pass", pending: [phone], ...changes,
});
async function render(table: string | null = "table", restaurant = "restaurant"): Promise<void> {
  await act(async () => root.render(<Probe table={table} restaurant={restaurant} />));
}
async function advance(ms = 30_000): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", calls);
  calls.mockReset().mockImplementation(async () => reply());
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  localStorage.clear();
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it("checks an approved phone every 30 seconds without repeating the join transaction", async () => {
  await render();
  expect(latest.pending).toEqual([phone]);
  expect(calls).toHaveBeenCalledOnce();
  await advance(60_000);
  expect(calls).toHaveBeenCalledTimes(3);
  expect(calls.mock.calls[0][1]?.method).toBe("POST");
  for (const [url, options] of calls.mock.calls.slice(1)) {
    expect(String(url)).toBe("/api/table-membership?restaurantId=restaurant&tableId=table&admission=1");
    expect(options?.method).toBeUndefined();
  }
});

it("backs off a waiting phone's join, pauses hidden, and goes read-only after approval", async () => {
  calls.mockImplementation(async () => reply({ status: "pending", pending: [] }));
  await render();
  await advance(MEMBER_POLL_MS);
  expect(calls).toHaveBeenCalledTimes(2);
  await advance(9_999);
  expect(calls).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(calls).toHaveBeenCalledTimes(3);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await advance(60_000);
  expect(calls).toHaveBeenCalledTimes(3);
  calls.mockImplementation(async () => reply());
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(latest.state?.status).toBe("approved");
  expect(calls.mock.calls[3][1]?.method).toBe("POST");
  await advance();
  expect(calls.mock.calls[4][1]?.method).toBeUndefined();
});

it("retains the same sitting's last good list on a secondary read failure, then recovers", async () => {
  await render();
  calls.mockImplementation(async () => reply({ pending: null }));
  await advance();
  expect(latest.state?.status).toBe("approved");
  expect(latest.pending).toEqual([phone]);
  expect(latest.error).toBe(false);
  expect(latest.pendingError).toBe(true);
  calls.mockImplementation(async () => reply({ pending: [] }));
  await advance();
  expect(latest.pending).toEqual([]);
  expect(latest.pendingError).toBe(false);
});

it("never carries requests from the previous sitting through a failed list read", async () => {
  await render();
  calls.mockImplementation(async () => reply({ sessionId: "new-sitting", pending: null }));
  await advance();
  expect(latest.pending).toEqual([]);
  expect(latest.state?.sessionId).toBe("new-sitting");
  expect(latest.pendingError).toBe(true);
});

it.each(["empty", "pending", "rejected"])("clears approved requests when admission becomes %s", async status => {
  await render();
  calls.mockImplementation(async () => reply({ status, pending: [] }));
  await advance();
  expect(latest.state?.status).toBe(status);
  expect(latest.pending).toEqual([]);
  expect(latest.pendingError).toBe(false);
});

it("retains last-good admission after a refused poll and retries on the regular interval", async () => {
  await render();
  calls.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  await advance();
  expect(latest.error).toBe(true);
  expect(latest.state?.status).toBe("approved");
  expect(latest.pending).toEqual([phone]);
  await advance();
  expect(latest.error).toBe(false);
  expect(calls).toHaveBeenCalledTimes(3);
});

it("does not overlap slow polls or replay them after teardown", async () => {
  let finish!: (response: Response) => void;
  calls.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render();
  await advance(15_000);
  expect(calls).toHaveBeenCalledOnce();
  await render(null);
  await act(async () => finish(reply()));
  await advance(15_000);
  expect(calls).toHaveBeenCalledOnce();
  expect(latest.state).toBeNull();
  expect(latest.pending).toEqual([]);
});

it("keeps refreshing admission on visibility and after an approval decision", async () => {
  await render();
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => latest.refresh());
  expect(calls).toHaveBeenCalledTimes(3);
});

it.each(["table", "restaurant"])("hides the previous %s before a new poll and ignores its late answer", async changed => {
  await render();
  let finish!: (response: Response) => void;
  calls.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await advance();
  const table = changed === "table" ? "new-table" : "table";
  const restaurant = changed === "restaurant" ? "new-restaurant" : "restaurant";
  calls.mockImplementation(async () => reply({ sessionId: "new-sitting", pending: [] }));
  await render(table, restaurant);
  expect(latest.state?.sessionId).toBe("new-sitting");
  expect(latest.pending).toEqual([]);
  await act(async () => finish(reply()));
  expect(latest.state?.sessionId).toBe("new-sitting");
  expect(latest.pending).toEqual([]);
});

it("does not poll without a table", async () => {
  await render(null);
  await advance(60_000);
  expect(calls).not.toHaveBeenCalled();
});

it("M2: shows a full sitting as a refusal and keeps polling when a place frees", async () => {
  calls.mockResolvedValueOnce(Response.json({ status: "full", sessionId: "sitting", diner: null, error: "full" }, { status: 429 }));
  await render();
  expect(latest.state?.status).toBe("full");
  expect(latest.error).toBe(false);
  expect(latest.pending).toEqual([]);
  calls.mockImplementation(async (_url, options) => options?.method === "POST"
    ? reply({ status: "pending", diner: "me", pending: [] }) : Response.json({ status: "join" }));
  await advance();
  expect(latest.state?.status).toBe("pending");
  expect(calls.mock.calls.slice(1).map(([, options]) => options?.method)).toEqual([undefined, "POST"]);
});
