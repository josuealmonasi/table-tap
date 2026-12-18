import { createHmac, randomUUID } from "node:crypto";
import { MARK } from "../api-fixtures.mjs";

/** A documentation address (TEST-NET-3) of its own, so its pickup allowance is nobody else's. */
const PICKUP_ADDRESS = "203.0.113.47";

/**
 * Every other pickup checkout case gets an address of its own too, from
 * 203.0.113.51 up (nothing else in the gate uses that range). A counter
 * checkout is limited to ten a minute per address (`isTableLimited`, the
 * "counter" table), and these cases sent from the gate's own address used up
 * that allowance: the next counter cases, pickup or not, answered 429.
 */
const ownAddress = (c, i) => c.headers ? c : { ...c, headers: { "x-forwarded-for": `203.0.113.${51 + i}` } };

/** The server's `pickupClientKey` for an address and a restaurant (rate-limit.ts). */
function pickupClientKey(address, restaurantId) {
  const secret = process.env.SUPABASE_SECRET_KEY ?? "";
  const client = createHmac("sha256", secret).update(address).digest("hex").slice(0, 20);
  return createHmac("sha256", secret).update(`${client}|pickup|${restaurantId}`).digest("hex").slice(0, 20);
}

// Order ahead: a pickup through the diner's checkout, and the owner's switch.
// The development seed switches it on; refusal cases switch it off explicitly.

const ALL_DAY = { enabled: true, rules: [{ days: [0, 1, 2, 3, 4, 5, 6], allDay: true }] };

/** Pickup switched on with all-day hours for one case, then put back as it was. */
async function withPickup(f, hours = ALL_DAY) {
  const r = f.restaurant.id;
  const { data: was } = await f.admin.from("restaurant_pickup_settings").select("*").eq("restaurant_id", r).maybeSingle();
  const { error } = await f.admin.from("restaurant_pickup_settings")
    .upsert({ restaurant_id: r, enabled: true, hours }, { onConflict: "restaurant_id" });
  if (error) throw new Error(`could not switch pickup on: ${error.message}`);
  return async () => {
    if (was) await f.admin.from("restaurant_pickup_settings").update(was).eq("restaurant_id", r);
    else await f.admin.from("restaurant_pickup_settings").delete().eq("restaurant_id", r);
  };
}

async function withPickupOff(f) {
  const r = f.restaurant.id;
  const { data: was } = await f.admin.from("restaurant_pickup_settings").select("*").eq("restaurant_id", r).maybeSingle();
  const { error } = await f.admin.from("restaurant_pickup_settings")
    .upsert({ restaurant_id: r, ...(was ?? {}), enabled: false }, { onConflict: "restaurant_id" });
  if (error) throw new Error(`could not switch pickup off: ${error.message}`);
  return async () => {
    if (was) await f.admin.from("restaurant_pickup_settings").upsert(was, { onConflict: "restaurant_id" });
    else await f.admin.from("restaurant_pickup_settings").delete().eq("restaurant_id", r);
  };
}

/** Pickup rows this restaurant has: a refused or failed checkout leaves none. */
async function pickupRows(f) {
  const { count, error } = await f.admin.from("order_pickups").select("order_id", { count: "exact", head: true })
    .eq("restaurant_id", f.restaurant.id);
  if (error) throw new Error(`could not count pickups: ${error.message}`);
  return count ?? 0;
}

export function checkoutPickupCases(fx) {
  const { restaurant, dish } = fx;
  const r = restaurant.id;
  const cart = [{ itemId: dish.id, name: dish.name, price: Number(dish.price), qty: 3, emoji: "🍽️", mods: {} }];
  const pickup = { name: `${MARK} Ana`, email: "nobody@tabletap.shop" };
  const cases = [
    { name: "POST /api/checkout (pickup, switched off)", as: "diner", method: "POST", path: "/api/checkout",
      arrange: async f => {
        const putReaderBack = await f.withCardReader();
        const putPickupBack = await withPickupOff(f);
        return async () => { await putPickupBack(); await putReaderBack(); };
      },
      body: { restaurantId: r, tableId: null, fulfilment: "pickup", pickup, note: MARK, items: cart },
      expect: [409], expectError: /para recoger|pickup orders/i },
    { name: "POST /api/checkout (pickup with a table)", as: "diner", method: "POST", path: "/api/checkout",
      body: async f => ({ restaurantId: r, tableId: f.billTableId, fulfilment: "pickup", pickup, note: MARK, items: cart }),
      expect: [400], expectError: /missing order data|faltan datos del pedido/i },
    { name: "POST /api/checkout (pickup paid later)", as: "diner", method: "POST", path: "/api/checkout",
      body: { restaurantId: r, tableId: null, fulfilment: "pickup", payLater: true, pickup, note: MARK, items: cart },
      expect: [400], expectError: /missing order data|faltan datos del pedido/i },
    { name: "POST /api/checkout (pickup without a name)", as: "diner", method: "POST", path: "/api/checkout",
      body: { restaurantId: r, tableId: null, fulfilment: "pickup", pickup: { name: " " }, note: MARK, items: cart },
      expect: [400], expectError: /quien recoge|collects it/i },
    // Outside the pickup hours: every day of the week but today, in the
    // restaurant's own time zone.
    { name: "POST /api/checkout (pickup outside its hours)", as: "diner", method: "POST", path: "/api/checkout",
      arrange: async f => {
        const { data } = await f.admin.from("restaurants").select("timezone").eq("id", r).single();
        const today = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
          .indexOf(new Intl.DateTimeFormat("en-US", { timeZone: data.timezone, weekday: "short" }).format(new Date()));
        const days = [0, 1, 2, 3, 4, 5, 6].filter(d => d !== today);
        const putReaderBack = await f.withCardReader();
        const putPickupBack = await withPickup(f, { enabled: true, rules: [{ days, allDay: true }] });
        return async () => { await putPickupBack(); await putReaderBack(); };
      },
      body: { restaurantId: r, tableId: null, fulfilment: "pickup", pickup, note: MARK, items: cart },
      expect: [409], expectError: /horario para recoger|pickup hours/i },
    // Another spelling of the same restaurant id would open another allowance.
    { name: "POST /api/checkout (pickup, a restaurant id without hyphens)", as: "diner", method: "POST",
      path: "/api/checkout",
      body: { restaurantId: r.replaceAll("-", ""), tableId: null, fulfilment: "pickup", pickup, note: MARK, items: cart },
      expect: [400], expectError: /missing order data|faltan datos del pedido/i },
    { name: "POST /api/checkout (pickup, a restaurant id in upper case)", as: "diner", method: "POST",
      path: "/api/checkout",
      arrange: f => withPickupOff(f),
      body: { restaurantId: r.toUpperCase(), tableId: null, fulfilment: "pickup", pickup, note: MARK, items: cart },
      // Read as this restaurant, which has pickup switched off.
      expect: [409], expectError: /para recoger|pickup orders/i },
    // One client holds at most two unpaid pickups at a restaurant. Two are
    // waiting under this address's key; the third is refused before Stripe.
    { name: "POST /api/checkout (pickup, a third unpaid pickup from one client)", as: "diner", method: "POST",
      path: "/api/checkout", headers: { "x-forwarded-for": PICKUP_ADDRESS },
      arrange: async f => {
        const key = pickupClientKey(PICKUP_ADDRESS, r);
        const putReaderBack = await f.withCardReader();
        const putPickupBack = await withPickup(f);
        const ids = [randomUUID(), randomUUID()];
        for (const id of ids) {
          const { error } = await f.admin.from("orders").insert({ id, restaurant_id: r, fulfilment: "pickup",
            status: "pending_payment", paid: false, note: MARK, items: [], subtotal: 10, service_fee: 0, tip: 0,
            tax_pct: 0, discount: 0, total: 10, currency: "MXN" });
          if (error) throw new Error(`could not create an unpaid pickup: ${error.message}`);
          const { error: rowError } = await f.admin.from("order_pickups").insert({ order_id: id, restaurant_id: r,
            prep_minutes: 20, promised_at: new Date(Date.now() + 20 * 60_000).toISOString(), client_key: key });
          if (rowError) throw new Error(`could not create its pickup row: ${rowError.message}`);
        }
        // Deleted before the next case: two unpaid pickups left behind would
        // hold slots, and the money gate would find orders nobody paid.
        return async () => {
          const { error: gone } = await f.admin.from("orders").delete().in("id", ids).eq("restaurant_id", r);
          if (gone) throw new Error(`could not delete the unpaid pickups: ${gone.message}`);
          const { count } = await f.admin.from("order_pickups").select("order_id", { count: "exact", head: true })
            .in("order_id", ids);
          if (count) throw new Error(`${count} unpaid pickup row(s) were left behind`);
          await f.admin.from("rate_limits").delete().eq("bucket", `pickup:${key}`);
          await putPickupBack();
          await putReaderBack();
        };
      },
      body: { restaurantId: r, tableId: null, fulfilment: "pickup", pickup, note: MARK, items: cart },
      expect: [429], expectError: /esperando pago|waiting for payment/i },
    // The whole pickup path as far as Stripe, which refuses the fake account:
    // the intake, the pickup writer and its frozen request all ran. Stripe
    // made no page, so the pending pickup, its contact and the fee go back.
    { name: "POST /api/checkout (pickup, reaches Stripe)", as: "diner", method: "POST", path: "/api/checkout",
      arrange: async f => {
        f.pickupRowsBefore = await pickupRows(f);
        const putReaderBack = await f.withCardReader();
        const putPickupBack = await withPickup(f);
        return async () => { await putPickupBack(); await putReaderBack(); };
      },
      body: { restaurantId: r, tableId: null, fulfilment: "pickup", pickup, note: MARK, items: cart },
      expect: [500], expectError: /pago falló|payment failed/i,
      effect: async f => {
        const since = new Date(Date.now() - 120_000).toISOString();
        const { data } = await f.admin.from("platform_fees").select("id, status")
          .eq("restaurant_id", r).eq("source", "order").gte("created_at", since);
        const rows = data ?? [];
        await f.admin.from("platform_fees").delete().in("id", rows.filter(x => x.status === "released").map(x => x.id));
        const left = await pickupRows(f);
        if (left !== f.pickupRowsBefore) return `a refused page left ${left - f.pickupRowsBefore} pickup row(s) behind`;
        return !rows.some(x => x.status === "open") || `the fee it reserved was left ${JSON.stringify(rows.map(x => x.status))}`;
      } },
  ];
  return cases.map(ownAddress);
}

export function pickupSettingsCases(fx) {
  const r = fx.restaurant.id;
  const restore = async f => {
    const { data: was } = await f.admin.from("restaurant_pickup_settings").select("*").eq("restaurant_id", r).maybeSingle();
    return async () => {
      if (was) await f.admin.from("restaurant_pickup_settings").update(was).eq("restaurant_id", r);
      else await f.admin.from("restaurant_pickup_settings").delete().eq("restaurant_id", r);
    };
  };
  return [
    { name: "POST /api/settings (pickup on without hours)", as: "owner", method: "POST", path: "/api/settings",
      arrange: async f => {
        const putSettingsBack = await restore(f);
        // The seed has hours, and switched-on settings must have them: both go.
        const { error } = await f.admin.from("restaurant_pickup_settings")
          .update({ enabled: false, hours: null }).eq("restaurant_id", r);
        if (error) throw new Error(`could not clear the pickup hours: ${error.message}`);
        return putSettingsBack;
      },
      body: { pickup_enabled: true },
      expect: [409], expectError: /horario para recoger|pickup hours/i },
    { name: "POST /api/settings (owner sets pickup hours and switches it on)", as: "owner", method: "POST",
      path: "/api/settings",
      arrange: async f => {
        const putReaderBack = await f.withCardReader();
        const putSettingsBack = await restore(f);
        return async () => { await putSettingsBack(); await putReaderBack(); };
      },
      body: { pickup_hours: ALL_DAY, pickup_prep_minutes: 25, pickup_enabled: true }, expect: [200],
      effect: async f => {
        const { data } = await f.admin.from("restaurant_pickup_settings").select("enabled, prep_minutes, hours")
          .eq("restaurant_id", r).maybeSingle();
        return (data?.enabled === true && data.prep_minutes === 25 && data.hours?.enabled === true)
          || `saved ${JSON.stringify(data)}`;
      } },
    { name: "POST /api/settings (manager cannot set pickup hours)", as: "manager", method: "POST", path: "/api/settings",
      body: { pickup_hours: ALL_DAY }, expect: [403],
      expectError: /no puedes cambiar ese ajuste|can.t change that setting/i },
    { name: "POST /api/settings (manager switches pickup off)", as: "manager", method: "POST", path: "/api/settings",
      arrange: restore, body: { pickup_enabled: false }, expect: [200] },
  ];
}

// Order ahead (PR 4): the counter's pickup desk, handoff by reference and a
// manager's no-show decision. Mutating handoffs and refunds remain covered by
// the SQL contracts (`pnpm sql`, pickup-handoff.mjs).
export function pickupDeskCases() {
  const nobody = "00000000-0000-4000-8000-000000000000";
  return [
    { name: "GET /api/pickups (cashier reads the desk)", as: "cashier", method: "GET", path: "/api/pickups",
      expect: [200], check: d => Array.isArray(d.pickups) || "no pickups list" },
    { name: "GET /api/pickups (outcomes for history)", as: "manager", method: "GET", path: `/api/pickups?orders=${nobody}`,
      expect: [200], check: d => (Array.isArray(d.outcomes) && d.outcomes.length === 0) || `answered ${JSON.stringify(d)}` },
    { name: "GET /api/pickups (waiter does not hand pickups over)", as: "waiter", method: "GET", path: "/api/pickups",
      expect: [403], expectError: /forbidden|sin permiso/i },
    { name: "GET /api/pickups (kitchen does not hand pickups over)", as: "kitchen", method: "GET", path: "/api/pickups",
      expect: [403], expectError: /forbidden|sin permiso/i },
    { name: "POST /api/pickups (a reference nobody holds)", as: "cashier", method: "POST", path: "/api/pickups",
      body: { ref: "AAAAA" }, expect: [404], expectError: /esa referencia|has that reference/i },
    { name: "POST /api/pickups (not a reference)", as: "cashier", method: "POST", path: "/api/pickups",
      body: { ref: "order-1" }, expect: [400], expectError: /invalid request|solicitud inválida/i },
    { name: "POST /api/pickups (waiter cannot hand over)", as: "waiter", method: "POST", path: "/api/pickups",
      body: { ref: "AAAAA" }, expect: [403], expectError: /forbidden|sin permiso/i },
    { name: "POST /api/pickups/no-show (cashier cannot decide)", as: "cashier", method: "POST", path: "/api/pickups/no-show",
      body: { orderId: nobody, decision: "keep", reason: "Never came", ref: nobody }, expect: [403],
      expectError: /forbidden|sin permiso/i },
    { name: "POST /api/pickups/no-show (no reason)", as: "manager", method: "POST", path: "/api/pickups/no-show",
      body: { orderId: nobody, decision: "refund", reason: " ", ref: nobody }, expect: [400],
      expectError: /invalid request|solicitud inválida/i },
    { name: "POST /api/pickups/no-show (an order that is not a pickup)", as: "manager", method: "POST",
      path: "/api/pickups/no-show", body: { orderId: nobody, decision: "keep", reason: "Never came", ref: nobody },
      expect: [404], expectError: /order not found|pedido no encontrado/i },
  ];
}
