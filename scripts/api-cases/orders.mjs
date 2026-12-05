import { MARK } from "../api-fixtures.mjs";
import { inactiveOrderCases } from "../api-inactive-orders.mjs";
import { kitchenTicketId } from "./helpers.mjs";

export function orderBoardCases(fx) {
  const { table, unpaidOrder } = fx;
  return [
    { name: "GET  /api/orders/takings (manager's own restaurant)", as: "manager", method: "GET",
      path: "/api/orders/takings", expect: [200],
      check: (d, f) => d.restaurantId === f.restaurant.id && d.currency === f.restaurant.currency
        && typeof d.collectedToday === "number" && Number.isFinite(d.collectedToday) || "missing or mismatched today's takings" },
    { name: "GET  /api/orders/takings (kitchen refused)", as: "kitchen", method: "GET",
      path: "/api/orders/takings", expect: [403], expectError: /sin permiso|forbidden/i },
    { name: "GET  /api/orders/takings (waiter refused)", as: "waiter", method: "GET",
      path: "/api/orders/takings", expect: [403], expectError: /sin permiso|forbidden/i },
    { name: "GET  /api/orders/takings (cashier refused)", as: "cashier", method: "GET",
      path: "/api/orders/takings", expect: [403], expectError: /sin permiso|forbidden/i },
    // A split share's or part payment's receipt prints PAY-<payment id>; the
    // search boxes send it here to learn which orders that money paid for.
    { name: "GET  /api/orders/by-payment (a receipt's PAY- code finds its order)", as: "waiter", method: "GET",
      arrange: async f => {
        const { data } = await f.admin.from("payments").select("id")
          .eq("restaurant_id", f.restaurant.id).eq("order_id", f.cashPaidOrder).limit(1).single();
        f.payCode = `PAY-${String(data?.id ?? "").slice(0, 8).toUpperCase()}`;
        return null;
      },
      path: f => `/api/orders/by-payment?code=${f.payCode ?? "PAY-000000"}`, expect: [200],
      check: (d, f) => Array.isArray(d.orderIds) && d.orderIds.includes(f.cashPaidOrder)
        || `did not resolve ${f.payCode} to its order (${JSON.stringify(d)})` },
    { name: "GET  /api/orders/by-payment (not a payment code)", as: "cashier", method: "GET",
      path: "/api/orders/by-payment?code=ORD-1960", expect: [400], expectError: /inválida|invalid/i },
    { name: "GET  /api/table-bill (table)", as: "waiter", method: "GET",
      path: `/api/table-bill?tableId=${table.id}`, expect: [200] },
    { name: "GET  /api/table-bill (counter)", as: "cashier", method: "GET",
      path: `/api/table-bill?orderId=${unpaidOrder}`, expect: [200],
      check: d => d.orders?.length === 1 || "did not find the counter order" },
    { name: "GET  /api/bill/discount/options", as: "manager", method: "GET",
      path: `/api/bill/discount/options?tableId=${table.id}`, expect: [200] },
    ...inactiveOrderCases(),
    // ── Stations: the bar and the kitchen each finish their part ─────────
    // One order with a drink and a plate. The bar finishing does not make it
    // ready; the kitchen finishing after it does. The floor cannot press it,
    // and a station with nothing in the order cannot either.
    { name: "POST /api/orders/station (the bar finishes its part)", as: "kitchen", method: "POST",
      path: "/api/orders/station",
      body: async f => ({ id: await kitchenTicketId(f, f.stationOrder), station: "bar", revision: 0 }), expect: [200],
      check: async (d, f) => {
        const { data } = await f.admin.from("orders").select("status, stations_ready").eq("id", f.stationOrder).single();
        if (d.status !== "preparing") return `answered ${d.status}, not preparing`;
        return data?.status === "preparing" && JSON.stringify(data.stations_ready) === '["bar"]' || `stored ${JSON.stringify(data)}`;
      } },
    // A "done" from before the ticket was sent back names an older cycle than
    // the order is on, and must not count (bl33 #3).
    { name: "POST /api/orders/station (a done from another preparation cycle)", as: "kitchen", method: "POST",
      path: "/api/orders/station", body: async f => ({ id: await kitchenTicketId(f, f.stationOrder), station: "kitchen", revision: 7 }),
      expect: [409], expectError: /se regresó|sent back/i,
      effect: async f => {
        const { data } = await f.admin.from("orders").select("status, stations_ready").eq("id", f.stationOrder).single();
        return data?.status === "preparing" && JSON.stringify(data.stations_ready) === '["bar"]' || `stored ${JSON.stringify(data)}`;
      } },
    { name: "POST /api/orders/station (a waiter cannot press it)", as: "waiter", method: "POST",
      path: "/api/orders/station", body: f => ({ id: f.stationOrder, station: "kitchen", revision: 0 }), expect: [403] },
    { name: "POST /api/orders/station (a station with nothing here)", as: "kitchen", method: "POST",
      path: "/api/orders/station", body: async f => ({ id: await kitchenTicketId(f, f.kitchenOnlyOrder), station: "bar", revision: 0 }), expect: [409],
      expectError: /nada que preparar|nothing to make/i },
    { name: "POST /api/orders/station (the kitchen finishes: the order is ready)", as: "kitchen", method: "POST",
      path: "/api/orders/station", body: async f => ({ id: await kitchenTicketId(f, f.stationOrder), station: "kitchen", revision: 0 }), expect: [200],
      check: async (d, f) => {
        const { data } = await f.admin.from("orders").select("status").eq("id", f.stationOrder).single();
        return d.status === "ready" && data?.status === "ready" || `answered ${d.status}, stored ${data?.status}`;
      } },
    { name: "POST /api/orders/station (an order already ready)", as: "kitchen", method: "POST",
      path: "/api/orders/station", body: async f => ({ id: await kitchenTicketId(f, f.stationOrder), station: "bar", revision: 0 }), expect: [409],
      expectError: /ya avanzó|already moved on/i },
    { name: "PATCH /api/orders (move)", as: "kitchen", method: "PATCH", path: "/api/orders",
      body: async f => ({ id: await kitchenTicketId(f, unpaidOrder), status: "preparing" }), expect: [200] },
    // A move that waited out a dropped connection carries the status it began
    // at. The order is "preparing" by now, so a queued "from: received" is
    // older than the board and must be refused rather than drag it backwards —
    // and the order must still be where the live board put it.
    { name: "PATCH /api/orders (a stale queued move loses)", as: "kitchen", method: "PATCH",
      path: "/api/orders", body: async f => ({ id: await kitchenTicketId(f, unpaidOrder), status: "received", from: "received" }),
      expect: [409], expectError: /ya cambió de etapa|has moved on/i,
      effect: async f => {
        const { data } = await f.admin.from("orders").select("status").eq("id", unpaidOrder).single();
        return data?.status === "preparing" || `a stale move left the order ${data?.status}`;
      } },
  ];
}

export function tableOrderCases(fx) {
  const { table, dish } = fx;
  return [
    // The order pad's live table list (sweep-live 8): this restaurant's tables, for floor staff only.
    { name: "GET /api/table-order (the waiter's live table list)", as: "waiter", method: "GET", path: "/api/table-order", expect: [200],
      check: d => Array.isArray(d) && d.some(t => t.id === table.id) && d.every(t => typeof t.label === "string") || `answered ${JSON.stringify(d).slice(0, 200)}` },
    { name: "GET /api/table-order (the kitchen has no order pad)", as: "kitchen", method: "GET", path: "/api/table-order", expect: [403] },
    // A waiter takes an order at a table. Unpaid: the table settles at the end.
    // `note: MARK` is not decoration: teardown deletes orders by that note, so a
    // case that places one without it leaves it behind for good. This one did,
    // every run, and the kitchen ticket with it.
    { name: "POST /api/table-order", as: "waiter", method: "POST", path: "/api/table-order",
      body: () => ({ tableId: table.id, note: MARK, ref: crypto.randomUUID(), items: [{ itemId: dish.id, name: dish.name,
        emoji: dish.emoji, price: Number(dish.price), qty: 1, mods: {} }] }),
      expect: [200, 403],
      // 403 when the tier does not carry it; 200 says it landed owing.
      check: d => !d.orderId || Number(d.total) > 0 || "created an order that owes nothing" },
    { name: "POST /api/table-order (kitchen refused)", as: "kitchen", method: "POST",
      path: "/api/table-order",
      body: { tableId: table.id, items: [{ itemId: dish.id, name: dish.name, emoji: dish.emoji,
        price: Number(dish.price), qty: 1, mods: {} }] },
      expect: [403] },
    { name: "POST /api/table-order (cashier refused — they have the till)", as: "cashier",
      method: "POST", path: "/api/table-order",
      body: { tableId: table.id, items: [{ itemId: dish.id, name: dish.name, emoji: dish.emoji,
        price: Number(dish.price), qty: 1, mods: {} }] },
      expect: [403] },
    { name: "POST /api/table-order (no table)", as: "waiter", method: "POST",
      path: "/api/table-order",
      body: { items: [{ itemId: dish.id, name: dish.name, emoji: dish.emoji,
        price: Number(dish.price), qty: 1, mods: {} }] },
      expect: [400] },
    { name: "POST /api/table-order (another restaurant's table)", as: "waiter", method: "POST",
      path: "/api/table-order",
      body: { tableId: "00000000-0000-4000-8000-000000000000",
        items: [{ itemId: dish.id, name: dish.name, emoji: dish.emoji,
          price: Number(dish.price), qty: 1, mods: {} }] },
      expect: [404, 403] },
  ];
}
