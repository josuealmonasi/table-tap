// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MenuItem } from "@/lib/types";
import { useLiveOrders } from "../useLiveOrders";
import { useLiveStock } from "../useLiveStock";
import { useLiveTableStatuses } from "../useLiveTableStatuses";

const fake = vi.hoisted(() => ({
  refresh: vi.fn(),
  from: vi.fn(),
  change: (_payload: unknown) => {},
  status: (_status: string) => {},
}));
const router = { refresh: fake.refresh };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/supabase/live-updates", () => ({ liveUpdatesEnabled: () => true }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
    from: fake.from,
    channel: () => ({
      on: (_type: string, _filter: unknown, change: typeof fake.change) => {
        fake.change = change;
        return {
          subscribe: (status: typeof fake.status) => {
            fake.status = status;
            status("SUBSCRIBED");
            return {};
          },
        };
      },
    }),
    removeChannel: vi.fn(),
  }),
}));

const dish = { id: "dish", stock: 8, available: true, price: 50 } as MenuItem;
const menu = [dish];
const extras: MenuItem[] = [];
const initialStatuses = {};
let root: Root;
let host: HTMLDivElement;
let hidden: boolean;

function Stock() {
  const { items } = useLiveStock("restaurant", menu, extras);
  return <span>{items[0].stock}</span>;
}

function TableStatuses() {
  const statuses = useLiveTableStatuses("restaurant", initialStatuses);
  return <span>{statuses.table?.owed ?? "free"}</span>;
}

function Bills() {
  useLiveOrders("restaurant");
  return null;
}

function notice(id = "dish", eventType = "UPDATE") {
  fake.change({ eventType, new: { id } });
}

function showTab(visible: boolean) {
  hidden = !visible;
  document.dispatchEvent(new Event("visibilitychange"));
}

async function tick() {
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  fake.refresh.mockClear();
  fake.from.mockReset();
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stockRead(result: { data: MenuItem[] | null; error?: object }) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    in: vi.fn(() => query),
    returns: async () => result,
  };
  fake.from.mockReturnValue(query);
  return query;
}

it("coalesces hidden stock updates into one scoped read when the tab returns", async () => {
  const query = stockRead({ data: [{ ...dish, stock: 6 }] });
  await act(async () => root.render(<Stock />));
  notice();
  showTab(false);
  notice();
  notice();
  await tick();
  expect(fake.from).not.toHaveBeenCalled();
  expect(fake.refresh).not.toHaveBeenCalled();

  showTab(true);
  await tick();
  expect(fake.from).toHaveBeenCalledExactlyOnceWith("menu_items");
  expect(query.eq).toHaveBeenCalledWith("restaurant_id", "restaurant");
  expect(query.in).toHaveBeenCalledExactlyOnceWith("id", ["dish"]);
  expect(host.textContent).toBe("6");
  expect(fake.refresh).not.toHaveBeenCalled();
});

it.each([
  { data: [{ ...dish, price: 55 }] },
  { data: [{ ...dish, available: false, stock: 0 }] },
  { data: [], error: { message: "unavailable" } },
])("refreshes the page for a catalog change or unread stock row", async result => {
  stockRead(result);
  await act(async () => root.render(<Stock />));
  notice();
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("8");
});

it("uses one full catch-up after a hidden disconnect or a quiet interval", async () => {
  await act(async () => root.render(<Stock />));
  showTab(false);
  notice();
  fake.status("CHANNEL_ERROR");
  fake.status("SUBSCRIBED");
  await tick();
  expect(fake.refresh).not.toHaveBeenCalled();
  showTab(true);
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(1);
  expect(fake.from).not.toHaveBeenCalled();

  showTab(false);
  showTab(true);
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(2);
});

it("refreshes the table balance without rebuilding QR codes", async () => {
  const query = {
    select: () => query,
    eq: () => query,
    is: () => query,
    not: () => query,
    order: () => query,
    range: async (from: number) => ({
      data: from === 0 ? [{ id: "order", table_id: "table", total: 50, currency: "MXN", status: "received" }] : [],
      error: null,
    }),
  };
  fake.from.mockReturnValue(query);
  await act(async () => root.render(<TableStatuses />));
  notice("order");
  await tick();
  expect(host.textContent).toBe("50");
  expect(fake.refresh).not.toHaveBeenCalled();
});

it("coalesces hidden bill-list changes into a full refresh for its server data", async () => {
  await act(async () => root.render(<Bills />));
  showTab(false);
  notice("one");
  notice("two");
  await tick();
  expect(fake.refresh).not.toHaveBeenCalled();
  showTab(true);
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(1);
});

it("queues one fresh stock read for updates received during a slow read", async () => {
  let finish!: (value: { data: MenuItem[] }) => void;
  const query = stockRead({ data: [{ ...dish, stock: 4 }] });
  const next = query.returns;
  query.returns = vi.fn(next).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));

  await act(async () => root.render(<Stock />));
  notice();
  await tick();
  notice();
  notice();
  await tick();
  expect(query.in).toHaveBeenCalledTimes(1);

  await act(async () => finish({ data: [{ ...dish, stock: 6 }] }));
  await tick();
  expect(query.in).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe("4");
  expect(fake.refresh).not.toHaveBeenCalled();
});
