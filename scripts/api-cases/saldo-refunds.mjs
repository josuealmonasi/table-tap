// Saldo, PR 5b: giving a top-up back and settling a failed refund. The demo has
// no top-up (it would leave journal rows that can never be deleted), so these
// cases prove each route checks the role first, refuses for the right reason
// and writes nothing. The refunds themselves are proven by `pnpm sql`.
const FORBIDDEN = /Sin permiso|Not allowed|Forbidden/i;
const NO_DEPOSIT = /No encontramos esa recarga|could not find that top-up/;
const NO_REFUND = /No encontramos esa devolución|could not find that refund/;
const AMOUNT = /monto a devolver válido|valid amount to give back/;
const ACTION = /reintentar con Stripe|try Stripe again/;
const MONTH = /Elige un mes válido|Choose a valid month/;
const NOBODY = "00000000-0000-4000-8000-000000000001";

/** Nothing reached the books: no refund, no attempt, no payout. */
const nothingWritten = async f => {
  const read = await Promise.all(["saldo_refunds", "saldo_refund_attempts", "saldo_refund_payouts"].map(table =>
    f.admin.from(table).select("id", { count: "exact", head: true }).eq("restaurant_id", f.restaurant.id)));
  const failed = read.find(r => r.error);
  if (failed) return `the saldo books could not be read: ${failed.error.message}`;
  return read.every(r => r.count === 0) || `a refused refund wrote ${read.map(r => r.count).join("/")} refund(s)/attempt(s)/payout(s)`;
};

export function saldoRefundCases() {
  const give = { fundingId: NOBODY, amountCents: 10000, key: "api-gate-saldo-refund-1" };
  const settle = { kind: "obligation", id: NOBODY, action: "retry", key: "api-gate-saldo-settle-1" };
  const refund = { method: "POST", path: "/api/saldo/refund", effect: nothingWritten };
  const settling = { method: "POST", path: "/api/saldo/refund/settle", effect: nothingWritten };
  const read = { method: "POST", path: "/api/saldo/refund/read", body: {} };
  const report = { method: "GET", path: "/api/saldo/report?month=2026-12", effect: nothingWritten };
  return [
    { ...read, name: "POST /api/saldo/refund/read (manager sees restaurant debt)", as: "manager", expect: [200] },
    { ...read, name: "POST /api/saldo/refund/read (cashier cannot read card value)", as: "cashier", expect: [403], expectError: FORBIDDEN },
    { ...refund, name: "POST /api/saldo/refund (manager, a top-up nobody made)", as: "manager", body: give, expect: [404], expectError: NO_DEPOSIT },
    { ...refund, name: "POST /api/saldo/refund (not an amount)", as: "owner", body: { ...give, amountCents: 0.5 }, expect: [400], expectError: AMOUNT },
    { ...refund, name: "POST /api/saldo/refund (a cashier gives no top-up back)", as: "cashier", body: give, expect: [403], expectError: FORBIDDEN },
    { ...settling, name: "POST /api/saldo/refund/settle (a refund nobody made)", as: "manager", body: settle, expect: [404], expectError: NO_REFUND },
    { ...settling, name: "POST /api/saldo/refund/settle (no such way to settle)", as: "owner", body: { ...settle, action: "forget" }, expect: [400], expectError: ACTION },
    { ...settling, name: "POST /api/saldo/refund/settle (a cashier settles nothing)", as: "cashier", body: { ...settle, action: "cash" }, expect: [403], expectError: FORBIDDEN },
    { ...report, name: "GET  /api/saldo/report (manager, one month)", as: "manager", expect: [200] },
    { ...report, name: "GET  /api/saldo/report (not a month)", as: "owner", path: "/api/saldo/report?month=2026-13", expect: [400], expectError: MONTH },
    { ...report, name: "GET  /api/saldo/report (a cashier sees no books)", as: "cashier", expect: [403], expectError: FORBIDDEN },
  ];
}
