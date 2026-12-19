// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTableMembership } from "../useTableMembership";
import { useTableBill } from "../useTableBill";
import { useSitting } from "../useSitting";
import { useFinishedOrders } from "../useOrderFinished";
import { useOnline } from "../useOnline";
import { useOfflineSales } from "../useOfflineSales";
import { useSlotReceiptOffer } from "../useSlotReceiptOffer";
import { useMenuFreshness } from "../useMenuFreshness";
import { useTrackedOrders } from "../useTrackedOrders";
import TableCalculator from "@/components/dashboard/TableCalculator.react-component";
import TrackerOverlay from "@/components/customer/TrackerOverlay.react-component";
import { rememberSitting } from "@/lib/table-binding";
import { readTimeoutMs } from "@/lib/poll-after-settle";

const state = vi.hoisted(() => ({ t: (key: string) => key, router: { refresh: vi.fn() }, toast: vi.fn() }));
vi.mock("@/lib/i18n/context", () => ({ useT: () => state.t }));
vi.mock("next/navigation", () => ({ useRouter: () => state.router }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => state.toast }));
vi.mock("@/components/ui/Modal.react-component", () => ({ Modal: () => null }));
vi.mock("@/hooks/useIsDesktop", () => ({ useIsDesktop: () => true }));
vi.mock("@/lib/offline-sales", async original => ({
  ...await original<typeof import("@/lib/offline-sales")>(),
  readHeld: () => [{ restaurantId: "restaurant", posRef: "sale", at: "2026-11-13" }],
  replayBody: () => ({}), markHeldError: vi.fn(),
}));

function Membership() { useTableMembership("restaurant", "table"); return null; }
function Bill() { useTableBill("restaurant", "table", true); return null; }
function Sitting() { useSitting("restaurant", "table"); return null; }
function Finished() { useFinishedOrders(["order"]); return null; }
function Online() { useOnline(); return null; }
function OfflineSales() { useOfflineSales("restaurant"); return null; }
function Receipt() { useSlotReceiptOffer({ restaurantId: "restaurant", tableId: "table", sessionId: "session" }); return null; }
function Calculator() { return <TableCalculator open tableId="table" tableLabel="1" currency="MXN" onClose={state.toast} onCollected={state.toast} />; }
function Tracker() { return <TrackerOverlay orderId="order" onClose={state.toast} />; }
function Tracked({ initialOrder }: { initialOrder: Parameters<typeof useTrackedOrders>[2] }) {
  const tracking = useTrackedOrders("restaurant", "table", initialOrder);
  return <><p>{tracking.trackIds.join(",")}</p>
    {tracking.tracking && <TrackerOverlay orderId={tracking.tracking} initialOrder={initialOrder}
      onClose={tracking.closeTracker} onFinished={tracking.finishTracking} />}</>;
}
function Menu({ enabled }: { enabled: boolean }) { useMenuFreshness(enabled); return null; }
const pollers = [
  { name: "useTableMembership", View: Membership, interval: 5_000, initial: 0 },
  { name: "useTableBill", View: Bill, interval: 10_000, initial: 0 },
  { name: "useSitting", View: Sitting, interval: 15_000, initial: 0 },
  { name: "useOrderFinished", View: Finished, interval: 15_000, initial: 0 },
  { name: "useOnline", View: Online, interval: 8_000, initial: 8_000 },
  { name: "useOfflineSales", View: OfflineSales, interval: 30_000, initial: 0 },
  { name: "useSlotReceiptOffer", View: Receipt, interval: 10_000, initial: 0 },
  { name: "TableCalculator", View: Calculator, interval: 5_000, initial: 0 },
  { name: "TrackerOverlay", View: Tracker, interval: 5_000, initial: 0 },
];
let root: Root;
let finish: (response: Response) => void;
const calls = vi.fn<typeof fetch>();
const reply = () => Response.json({ open: true, status: "received", id: "order", restaurant_id: "restaurant", table_id: "table", payments: [], splitOrderIds: [], orders: [] });
/** A read slower than the interval, but inside its timeout (audit of #648). */
const slow = (interval: number) => readTimeoutMs(interval) - 100;
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.router.refresh.mockClear();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  localStorage.clear(); sessionStorage.clear(); rememberSitting("restaurant", "session", "other-table");
  calls.mockReset().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", calls); root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it.each(pollers)("$name waits a full interval after a slow read", async ({ View, interval, initial, name }) => {
  // Held sales retry while the browser says it is online; refusal keeps the sale held.
  if (name === "useOfflineSales") vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  await act(async () => root.render(<View />));
  if (initial) await advance(initial);
  expect(calls).toHaveBeenCalledTimes(1);
  await advance(slow(interval));
  expect(calls).toHaveBeenCalledTimes(1);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  expect(calls).toHaveBeenCalledTimes(1);
  const result = () => name === "useOnline" || name === "useOfflineSales" ? Response.json({}, { status: 503 })
    : name === "useTableMembership" ? Response.json({ status: "pending", sessionId: "session" }) : reply();
  await act(async () => finish(result()));
  await advance(interval - 1);
  expect(calls).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(calls).toHaveBeenCalledTimes(2);
  await advance(slow(interval));
  expect(calls).toHaveBeenCalledTimes(2);
  await act(async () => finish(result()));
  await advance((name === "useTableMembership" ? interval * 2 : interval) - 1);
  expect(calls).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(calls).toHaveBeenCalledTimes(3);
  await act(async () => root.unmount());
  await act(async () => finish(reply()));
  await advance(interval * 3);
  expect(calls).toHaveBeenCalledTimes(3);
});

it.each(pollers)("$name keeps its hidden-tab behaviour", async ({ View, interval, initial, name }) => {
  const paused = ["useTableMembership", "useTableBill", "useSitting", "useOrderFinished", "useSlotReceiptOffer", "TableCalculator", "TrackerOverlay"].includes(name);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  if (name === "useOfflineSales") vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  await act(async () => root.render(<View />));
  await advance(initial + Math.min(interval * 2, slow(interval)));
  expect(calls).toHaveBeenCalledTimes(paused ? 0 : 1);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(calls).toHaveBeenCalledTimes(1);
});

it.each(pollers)("$name polls again after a read that never answers", async ({ View, interval, initial, name }) => {
  // Audit of #648: a half-open connection must not freeze the poll.
  // A held sale's POST is never abandoned mid-write; admission has its own deadline (membershipDeadline).
  if (name === "useOfflineSales" || name === "useTableMembership") return;
  // Like the browser's fetch, the mock gives up when its signal aborts.
  calls.mockImplementation((_url, init) => new Promise((resolve, reject) => {
    finish = resolve;
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  }));
  await act(async () => root.render(<View />));
  if (initial) await advance(initial);
  expect(calls).toHaveBeenCalledTimes(1);
  await advance(readTimeoutMs(interval) + interval);
  expect(calls).toHaveBeenCalledTimes(2);
});

it("stops probing once the server answers successfully", async () => {
  await act(async () => root.render(<Online />));
  await advance(8_000);
  expect(calls).toHaveBeenCalledOnce();
  await act(async () => finish(Response.json({})));
  await advance(32_000);
  expect(calls).toHaveBeenCalledOnce();
});

it("stops rechecking once the other table is closed", async () => {
  await act(async () => root.render(<Sitting />));
  await act(async () => finish(reply()));
  await advance(15_000);
  expect(calls).toHaveBeenCalledTimes(2);
  await act(async () => finish(Response.json({ open: false })));
  await advance(60_000);
  expect(calls).toHaveBeenCalledTimes(2);
});

it.each([false, true])("keeps tracking delivered food until it is paid: %s", async paid => {
  await act(async () => root.render(<Tracker />));
  await act(async () => finish(reply()));
  await advance(5_000);
  expect(calls).toHaveBeenCalledTimes(2);
  await act(async () => finish(Response.json({ id: "order", status: "completed", paid, restaurant_id: "restaurant", table_id: "table" })));
  await advance(20_000);
  // A paid order asks about ratings once; only its status poll must stop.
  expect(calls.mock.calls.filter(([url]) => String(url).startsWith("/api/order-status"))).toHaveLength(paid ? 2 : 3);
});

it("the visible tracker owns its order read and retires it on completion", async () => {
  const initialOrder = await reply().json();
  calls.mockImplementation(async () => reply());
  await act(async () => root.render(<Tracked initialOrder={initialOrder} />));
  expect(calls).not.toHaveBeenCalled();
  await advance(15_000);
  expect(calls).toHaveBeenCalledTimes(3);
  calls.mockImplementation(async () => Response.json({ ...initialOrder, status: "completed", paid: true }));
  await advance(60_000);
  expect(calls.mock.calls.filter(([url]) => String(url).startsWith("/api/order-status"))).toHaveLength(4);
});

it("retires a deleted remembered order after one definitive status read", async () => {
  await act(async () => root.render(<Finished />));
  await act(async () => finish(Response.json({}, { status: 404 })));
  await advance(60_000);
  expect(calls).toHaveBeenCalledOnce();
});

it("resumes a menu once after the tracker closes and only when the tab is visible", async () => {
  await act(async () => root.render(<Menu enabled={false} />));
  await advance(120_000);
  expect(state.router.refresh).not.toHaveBeenCalled();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => root.render(<Menu enabled />));
  await advance(90_000);
  expect(state.router.refresh).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(state.router.refresh).toHaveBeenCalledOnce();
  await advance(45_000);
  expect(state.router.refresh).toHaveBeenCalledTimes(2);
});
