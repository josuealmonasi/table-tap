// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberSitting, recallSitting } from "@/lib/table-binding";
import { useSitting, ELSEWHERE_RECHECK_MS, type OpenElsewhere } from "@/hooks/useSitting";

let seen: OpenElsewhere | null = null;
function Probe() { seen = useSitting("r1", "table-2"); return null; }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("clears the other-table notice once that bill is paid, without a rescan (A5)", async () => {
  rememberSitting("r1", "sitting-1", "table-1");
  let open = true;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(open ? { open: true, tableLabel: "1", owed: 100 } : { open: false })));
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await act(async () => {});
  expect(seen).toMatchObject({ tableLabel: "1", owed: 100, tableId: "table-1" });
  open = false;
  await act(async () => { await vi.advanceTimersByTimeAsync(ELSEWHERE_RECHECK_MS); });
  await act(async () => {});
  expect(seen).toBeNull();
  expect(recallSitting("r1")).toBeNull();
  await act(async () => root.unmount());
});

it("keeps the notice while hidden and checks for settlement immediately on return", async () => {
  rememberSitting("r1", "sitting-1", "table-1");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const fetchSession = vi.fn()
    .mockResolvedValueOnce(Response.json({ open: true, tableLabel: "1", owed: 100 }))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ open: false }));
  vi.stubGlobal("fetch", fetchSession);
  const root = createRoot(document.createElement("div"));
  const setVisibility = async (state: DocumentVisibilityState) => {
    visibility.mockReturnValue(state);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  };
  try {
    await act(async () => root.render(<Probe />));
    await setVisibility("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(ELSEWHERE_RECHECK_MS * 2); });
    expect(fetchSession).toHaveBeenCalledTimes(1);
    expect(seen?.owed).toBe(100);

    await setVisibility("visible");
    expect(fetchSession).toHaveBeenCalledTimes(2);
    expect(seen?.owed).toBe(100);
    expect(recallSitting("r1")?.sessionId).toBe("sitting-1");

    await act(async () => { await vi.advanceTimersByTimeAsync(ELSEWHERE_RECHECK_MS); });
    expect(fetchSession).toHaveBeenCalledTimes(3);
    expect(seen).toBeNull();
    expect(recallSitting("r1")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    visibility.mockRestore();
  }
});
