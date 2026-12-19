// Saldo, PR 4 of 6: paying with the balance. Nobody in the demo holds one (a
// load leaves journal rows that can never be deleted), so these cases prove
// each route checks the role before the card, refuses for the right reason,
// and writes nothing. The payments are proven by `pnpm sql` (saldo-spend.mjs).
const FORBIDDEN = /Sin permiso|Not allowed|Forbidden/i;
const UNKNOWN_CARD = /No encontramos esa tarjeta|could not find that card/;
const OFFLINE = /Pagar con saldo necesita conexión|Paying with saldo needs a connection/;
const GONE = /cobro con saldo ya no está vigente|saldo payment is no longer valid/;
const ONLINE = /cobre el resto en efectivo|take the rest in cash/;
const AMOUNT = /monto de saldo válido|valid saldo amount/;
const ON_ACCOUNT = /cuenta abierta no se paga con saldo|open account cannot be paid with saldo/;
const CODE = "ABCDEFGHJKMN";
const NOBODY = "00000000-0000-4000-8000-000000000001";

/** Nothing reached the books: no quote, no hold, no saldo payment. */
const nothingWritten = async f => {
  const count = (table, scope = q => q) =>
    scope(f.admin.from(table).select("id", { count: "exact", head: true }).eq("restaurant_id", f.restaurant.id));
  const read = await Promise.all([count("saldo_quotes"), count("saldo_holds"), count("payments", q => q.eq("method", "saldo"))]);
  const failed = read.find(r => r.error);
  if (failed) return `the saldo books could not be read: ${failed.error.message}`;
  return read.every(r => r.count === 0) || `a refused spend wrote ${read.map(r => r.count).join("/")} quote(s)/hold(s)/payment(s)`;
};

export function saldoSpendCases(fx) {
  const { restaurant, dish } = fx;
  const line = { itemId: dish.id, name: dish.name, price: Number(dish.price), qty: 1, emoji: "🍽️", mods: {} };
  const till = { code: CODE, key: "api-gate-saldo-quote-1", posRef: "00000000-0000-4000-8000-00000000a501", items: [line] };
  const sale = { posRef: "00000000-0000-4000-8000-00000000a502", items: [line] };
  const base = { method: "POST", effect: nothingWritten };
  return [
    { ...base, name: "POST /api/saldo/quote (unknown card: refused, nothing held)", as: "cashier",
      path: "/api/saldo/quote", body: till, expect: [404], expectError: UNKNOWN_CARD },
    { ...base, name: "POST /api/saldo/quote (a waiter rings no counter sale)", as: "waiter",
      path: "/api/saldo/quote", body: till, expect: [403], expectError: FORBIDDEN },
    { ...base, name: "POST /api/saldo/quote (a cook collects nothing)", as: "kitchen",
      path: "/api/saldo/quote", body: { ...till, posRef: undefined, orderIds: [NOBODY] }, expect: [403], expectError: FORBIDDEN },
    { ...base, name: "POST /api/saldo/quote (the offline till: refused)", as: "cashier",
      path: "/api/saldo/quote", body: { ...till, offline: { queuedAt: 1 } }, expect: [409], expectError: OFFLINE },
    { ...base, name: "POST /api/saldo/collect (a quote nobody made)", as: "waiter",
      path: "/api/saldo/collect", body: { quoteId: NOBODY, method: "cash" }, expect: [409], expectError: GONE },
    { ...base, name: "POST /api/saldo/collect (the rest on an online card)", as: "waiter",
      path: "/api/saldo/collect", body: { quoteId: NOBODY, method: "online" }, expect: [409], expectError: ONLINE },
    { ...base, name: "POST /api/saldo/cancel (a quote nobody made)", as: "cashier",
      path: "/api/saldo/cancel", body: { quoteId: NOBODY }, expect: [409], expectError: GONE },
    { ...base, name: "POST /api/saldo/pay (unknown card)", as: "diner",
      path: "/api/saldo/pay", body: { restaurantId: restaurant.id, tableId: fx.table.id, orderIds: [NOBODY], code: CODE,
        maxCents: 10000, key: "api-gate-saldo-diner-1" }, expect: [404], expectError: UNKNOWN_CARD },
    { ...base, name: "POST /api/saldo/pay (no amount shown)", as: "diner",
      path: "/api/saldo/pay", body: { restaurantId: restaurant.id, tableId: fx.table.id, orderIds: [NOBODY], code: CODE,
        key: "api-gate-saldo-diner-2" }, expect: [400], expectError: AMOUNT },
    { ...base, name: "POST /api/pos/order (saldo without a quote)", as: "cashier",
      path: "/api/pos/order", body: { ...sale, method: "saldo" }, expect: [409], expectError: GONE },
    { ...base, name: "POST /api/pos/order (saldo on an account)", as: "cashier",
      path: "/api/pos/order", body: { ...sale, method: "account", accountId: NOBODY, saldoQuote: NOBODY },
      expect: [409], expectError: ON_ACCOUNT },
  ];
}
