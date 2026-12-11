// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openBills } from "@/lib/open-bills";
import type { Order } from "@/lib/types";

const { toast, refresh, state } = vi.hoisted(() => ({
  toast: vi.fn(), refresh: vi.fn(), state: { scanned: "order-a" as string | null, found: null as Record<string, unknown> | null },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }), useSearchParams: () => ({ get: () => state.scanned }),
}));
vi.mock("@/lib/i18n/context", () => ({ useT: () => (key: string, vars?: { restaurant?: string }) =>
  vars?.restaurant ? `${key}:${vars.restaurant}` : key }));
vi.mock("@/components/ui/Toast.react-component", () => ({ useToast: () => toast }));
vi.mock("@/hooks/useLiveOrders", () => ({ useLiveOrders: () => ({ refresh, refreshing: false }) }));
// A scan that is no open bill is looked up among this restaurant's sales; none here.
vi.mock("@/lib/supabase/client", () => ({ createClient: () => {
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: state.found, error: null }) };
  return { from: () => q };
} }));
vi.mock("@/components/layout/Breadcrumb.react-component", () => ({ default: () => null }));
vi.mock("../BillApprovals.react-component", () => ({ default: () => null }));
vi.mock("../BillDiscountDialog.react-component", () => ({ default: () => <span data-promotion /> }));
vi.mock("../loyalty/StampCard.react-component", () => ({ default: () => null }));
vi.mock("../OpenBillRow.react-component", () => ({ default: ({ bill, onOpen }: { bill: { total: number }; onOpen: (bill: { total: number }) => void }) => <button data-bill-row onClick={() => onOpen(bill)}>{bill.total}</button> }));
vi.mock("../ScanToCollect.react-component", () => ({ default: ({ onFound }: { onFound: (id: string) => void }) =>
  <button onClick={() => onFound("order-a")}>scan</button> }));
vi.mock("../OrderDetailDialog.react-component", () => ({ default: () => <span data-detail /> }));
vi.mock("../SettleTableDialog.react-component", () => ({ default: ({ onClose }: { onClose: () => void }) =>
  <button data-collection onClick={onClose}>close collection</button> }));
import BillsPanel from "../BillsPanel.react-component";

let root: Root;
let container: HTMLDivElement;
async function render(total = 100, divided = false) {
  const bills = openBills([{ id: "order-a", total, table_id: null, paid: false,
    status: "completed", items: [], created_at: "2026-10-27T12:00:00Z" } as unknown as Order]);
  if (divided) bills[0].split = { shares: 2, paidShares: 1 };
  await act(async () => root.render(<React.StrictMode><BillsPanel bills={bills} requests={[]} writeOffs={[]}
    restaurantId="r1" restaurantName="Casa Demo" currency="MXN" canApprove canSettle canCollectInParts canDiscount
    canChargeAccount askedToPay={[]} /></React.StrictMode>));
}
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.scanned = "order-a"; state.found = null; toast.mockClear(); container = document.createElement("div"); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
it("consumes a URL scan once: a refreshed bill never reopens a dismissed collection", async () => {
  await render();
  expect(container.querySelector("[data-collection]")).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>("[data-collection]")!.click());
  await render(75);
  expect(container.textContent).toContain("75");
  expect(container.querySelector("[data-collection]")).toBeNull();
  await act(async () => Array.from(container.querySelectorAll("button")).find(b => b.textContent === "scan")!.click());
  expect(container.querySelector("[data-collection]")).not.toBeNull();
});
it("reports a foreign or missing URL scan once, even after bill refreshes", async () => {
  state.scanned = "foreign-order";
  await render(); await render(75);
  expect(toast).toHaveBeenCalledTimes(1);
  // Names the restaurant: the sale may be another location's, or reset away.
  expect(toast).toHaveBeenCalledWith("scan.notHere:Casa Demo", "error");
  expect(container.querySelector("[data-collection]")).toBeNull();
});
it("accepts a new URL scan after navigation clears the previous one", async () => {
  await render();
  await act(async () => container.querySelector<HTMLButtonElement>("[data-collection]")!.click());
  state.scanned = null; await render();
  state.scanned = "order-a"; await render();
  expect(container.querySelector("[data-collection]")).not.toBeNull();
});

it("a divided-bill row opens the same collection door as its collect button", async () => {
  state.scanned = null; await render(100, true);
  await act(async () => container.querySelector<HTMLButtonElement>("[data-bill-row]")!.click());
  expect(container.querySelector("[data-collection]")).not.toBeNull();
  expect(container.querySelector("[data-promotion]")).toBeNull();
});

it("a scanned sale that is already settled opens its detail and says it is closed", async () => {
  state.scanned = "paid-order";
  state.found = { id: "paid-order", status: "completed", paid: true, items: [], total: 50 };
  await render();
  expect(toast).toHaveBeenCalledWith("scan.closed");
  expect(container.querySelector("[data-detail]")).not.toBeNull();
});
