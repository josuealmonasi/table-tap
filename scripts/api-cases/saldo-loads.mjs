// Saldo, PR 3 of 6: loading saldo online and at the till. The demo restaurant
// has saldo off (no switch row, PR 6 adds the screen), and a load that went
// through would leave journal rows that can never be deleted, so these cases
// prove the routes answer and refuse for the right reason, and that nothing was
// written. The loads themselves are proven by `pnpm sql` (saldo-loads.mjs).
const UNAVAILABLE = /no ofrece recargas de saldo|not offering saldo top-ups/;
const OFFLINE = /necesitan conexión|need a connection/;
const FORBIDDEN = /Sin permiso|Not allowed|Forbidden/i;
const CODE = "ABCDEFGHJKMN";
const TERMS = "saldo-2026-12-borrador";

/** Nothing reached the books: no funding, no reservation. */
const nothingWritten = async f => {
  const [fundings, reservations] = await Promise.all([
    f.admin.from("saldo_fundings").select("id", { count: "exact", head: true }).eq("restaurant_id", f.restaurant.id),
    f.admin.from("saldo_load_reservations").select("id", { count: "exact", head: true }).eq("restaurant_id", f.restaurant.id),
  ]);
  if (fundings.error || reservations.error) return `the saldo books could not be read: ${(fundings.error ?? reservations.error).message}`;
  return fundings.count === 0 && reservations.count === 0 || `a refused load wrote ${fundings.count} funding(s)`;
};

export function saldoLoadCases(fx) {
  const r = fx.restaurant.id;
  const online = { restaurantId: r, code: CODE, amountCents: 20000, termsVersion: TERMS, key: "api-gate-saldo-online" };
  const till = { code: CODE, amountCents: 20000, rail: "cash", termsVersion: TERMS, key: "api-gate-saldo-till-1" };
  return [
    { name: "POST /api/saldo/load (saldo off: refused, nothing reserved)", as: "diner", method: "POST",
      path: "/api/saldo/load", body: online, expect: [409], expectError: UNAVAILABLE, effect: nothingWritten },
    { name: "POST /api/saldo/load (not an amount)", as: "diner", method: "POST",
      path: "/api/saldo/load", body: { ...online, amountCents: "200" }, expect: [400] },
    { name: "POST /api/saldo/till-load (cashier, saldo off: refused)", as: "cashier", method: "POST",
      path: "/api/saldo/till-load", body: till, expect: [409], expectError: UNAVAILABLE, effect: nothingWritten },
    { name: "POST /api/saldo/till-load (the offline till: refused)", as: "cashier", method: "POST",
      path: "/api/saldo/till-load", body: { ...till, offline: { queuedAt: 1 } }, expect: [409], expectError: OFFLINE,
      effect: nothingWritten },
    { name: "POST /api/saldo/till-load (a waiter does not take top-ups)", as: "waiter", method: "POST",
      path: "/api/saldo/till-load", body: till, expect: [403], expectError: FORBIDDEN, effect: nothingWritten },
  ];
}
