// @vitest-environment jsdom
import React, { act, startTransition, Suspense, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TableStatus } from "@/lib/table-status";
import type { MenuItem } from "@/lib/types";
import { useLiveOrders } from "../useLiveOrders";
import { useLiveStock } from "../useLiveStock";
import { useLiveTableStatuses } from "../useLiveTableStatuses";

const fake = vi.hoisted(() => ({
  refresh: vi.fn(),
  from: vi.fn(),
  change: vi.fn<(payload: unknown) => void>(),
  status: vi.fn<(status: string) => void>(),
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
        fake.change.mockImplementation(change);
        return {
          subscribe: (status: typeof fake.status) => {
            fake.status.mockImplementation(status);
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
const lunch = { ...dish, id: "lunch" };
const tableStatuses: Record<string, TableStatus> = { newTable: { free: false, owed: 200, orders: 1 } };
const emptyStatuses = {};
let root: Root;
let host: HTMLDivElement;
let hidden: boolean;

interface OrderingProps {
  items: MenuItem[];
  linkedExtra?: boolean;
  heldCash?: number;
  draft?: boolean;
}

let refresh: () => void;
let hold: () => () => void;

function Ordering({ items, linkedExtra = false, heldCash = 0, draft = false }: OrderingProps) {
  ({ refresh, hold } = useLiveStock("restaurant", draft));
  return <>{items.map(item => <span key={item.id}>{item.id}:{item.stock} </span>)}
    {linkedExtra && <button>Extra cheese</button>}
    <button disabled={heldCash > 0}>Close drawer</button>
  </>;
}

function Tables({ added = false }: { added?: boolean }) {
  const ids = added ? ["table", "newTable"] : ["table"];
  const { statusMap: statuses } = useLiveTableStatuses("restaurant", added ? tableStatuses : emptyStatuses);
  return <>{ids.map(id => <span key={id}>{id}:{statuses.get(id)?.owed ?? 0} </span>)}</>;
}

function Bills() {
  useLiveOrders("restaurant");
  return null;
}

function notice(id = "dish", tableId?: string) {
  fake.change({ eventType: "UPDATE", new: { id, table_id: tableId ?? null }, old: {} });
}

function showTab(visible: boolean) {
  hidden = !visible;
  document.dispatchEvent(new Event("visibilitychange"));
}

async function tick(ms = 400) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  fake.refresh.mockReset();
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

function stockRead(row: MenuItem) {
  const query = {
    select: () => query,
    eq: () => query,
    in: () => query,
    returns: async () => ({ data: [row] }),
  };
  fake.from.mockReturnValue(query);
}

it("catches up missed stock when another dish's notice arrives while hidden", async () => {
  const laterDish = { ...dish, stock: 6 };
  stockRead(laterDish);
  await act(async () => root.render(<Ordering items={[dish, lunch]} />));
  fake.refresh.mockImplementation(() => root.render(<Ordering items={[laterDish, { ...lunch, stock: 5 }]} />));

  showTab(false);
  notice();
  notice();
  await tick();
  expect(fake.refresh).not.toHaveBeenCalled();
  showTab(true);
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("lunch:5");
});

it("drops removed extras even when the product row is unchanged", async () => {
  stockRead(dish);
  await act(async () => root.render(<Ordering items={[dish]} linkedExtra />));
  expect(host.textContent).toContain("Extra cheese");
  fake.refresh.mockImplementation(() => root.render(<Ordering items={[dish]} />));

  notice();
  await tick();
  expect(host.textContent).not.toContain("Extra cheese");
});

it("queues a fresh page snapshot after an older order refresh", async () => {
  stockRead({ ...dish, stock: 6 });
  await act(async () => root.render(<Ordering items={[dish]} />));
  // The waiter's refresh has read 7. Hold that response until after a second sale.
  let deliverOlder!: () => void;
  let deliverNewer!: () => void;
  fake.refresh
    .mockImplementationOnce(() => { deliverOlder = () => root.render(<Ordering items={[{ ...dish, stock: 7 }]} />); })
    .mockImplementationOnce(() => { deliverNewer = () => root.render(<Ordering items={[{ ...dish, stock: 6 }]} />); });
  router.refresh();

  notice();
  await tick();
  await act(async () => deliverOlder());
  expect(fake.refresh).toHaveBeenCalledTimes(2);
  await act(async () => deliverNewer());
  expect(host.textContent).toContain("dish:6");
});

it("shows a newly occupied table and its balance after an order notice", async () => {
  const query = {
    select: () => query, eq: () => query, is: () => query, not: () => query, order: () => query,
    range: async (from: number) => ({
      data: from === 0 ? [{ table_id: "newTable", total: 200, currency: "MXN", status: "received" }] : [],
    }),
  };
  fake.from.mockReturnValue(query);
  await act(async () => root.render(<Tables />));
  fake.refresh.mockImplementation(() => root.render(<Tables added />));

  notice("order", "newTable");
  await tick();
  expect(host.textContent).toContain("newTable:200");
});

it("unblocks drawer close on the next sale after held cash clears", async () => {
  stockRead({ ...dish, stock: 7 });
  await act(async () => root.render(<Ordering items={[dish]} heldCash={1} />));
  expect(host.querySelector("button")?.disabled).toBe(true);
  fake.refresh.mockImplementation(() => root.render(<Ordering items={[{ ...dish, stock: 7 }]} />));

  notice();
  await tick();
  expect(host.querySelector("button")?.disabled).toBe(false);
});

it("drops a closed menu on a stock notice from a still-open menu", async () => {
  stockRead({ ...dish, stock: 7 });
  await act(async () => root.render(<Ordering items={[dish, lunch]} />));
  expect(host.textContent).toContain("lunch:");
  fake.refresh.mockImplementation(() => root.render(<Ordering items={[{ ...dish, stock: 7 }]} />));

  notice();
  await tick();
  expect(host.textContent).not.toContain("lunch:");
});

it("coalesces hidden bill-list changes into a full refresh for its server data", async () => {
  await act(async () => root.render(<Bills />));
  showTab(false);
  notice("one");
  notice("two");
  fake.status("CHANNEL_ERROR");
  fake.status("SUBSCRIBED");
  await tick();
  expect(fake.refresh).not.toHaveBeenCalled();
  showTab(true);
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(1);
});

it("defers offline and draft refreshes until both blockers are gone", async () => {
  let online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  await act(async () => root.render(<Ordering items={[dish]} />));
  notice();
  online = false;
  await tick();
  expect(fake.refresh).not.toHaveBeenCalled();
  await act(async () => root.render(<Ordering items={[dish]} draft />));
  online = true;
  window.dispatchEvent(new Event("online"));
  notice();
  await tick();
  expect(fake.refresh).not.toHaveBeenCalled();
  await act(async () => root.render(<Ordering items={[dish]} />));
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(1);
});

it("shares a refresh for local success and its stock notice and ignores counter orders on Tables", async () => {
  await act(async () => root.render(<Tables />));
  notice("counter");
  await tick();
  expect(fake.refresh).not.toHaveBeenCalled();
  await act(async () => root.render(<Ordering items={[dish]} />));
  const finishWrite = hold();
  notice();
  await tick(800);
  expect(fake.refresh).not.toHaveBeenCalled();
  await act(async () => {
    refresh();
    finishWrite();
  });
  notice();
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(1);
});

it("bounds a stream of changes, follows an in-flight refresh once, and catches up only on rejoin", async () => {
  let update!: () => void;
  let resolve!: () => void;
  let waiting = true;
  const hold = new Promise<void>(done => { resolve = () => { waiting = false; done(); }; });
  function Page() {
    const [version, setVersion] = useState(0);
    update = () => setVersion(previous => previous + 1);
    if (version === 1 && waiting) throw hold;
    return <Ordering items={[dish]} />;
  }
  await act(async () => root.render(<Suspense fallback={null}><Page /></Suspense>));
  fake.refresh.mockImplementation(() => startTransition(() => update()));
  for (let n = 0; n < 8; n++) {
    notice();
    await tick(250);
  }
  expect(fake.refresh).toHaveBeenCalledTimes(1);
  notice();
  await tick();
  notice();
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(1);
  await act(async () => resolve());
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(2);
  fake.status("CHANNEL_ERROR");
  await tick();
  fake.status("TIMED_OUT");
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(2);
  fake.status("SUBSCRIBED");
  await tick();
  expect(fake.refresh).toHaveBeenCalledTimes(3);
});
