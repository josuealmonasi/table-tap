// A lost Saldo card. The demo has no balance (its rows could never be deleted),
// so these prove each route checks the role, refuses for the right reason and
// writes nothing. The steps themselves are proven by `pnpm sql`.
const FORBIDDEN = /Sin permiso|Not allowed|Forbidden/i;
const NOT_FOUND = /No encontramos un saldo|could not find a balance/;
const NO_REQUEST = /No encontramos esa solicitud|could not find that request/;
const PROOF = /Escribe el folio de la recarga|Enter the top-up receipt/;
const NOBODY = "00000000-0000-4000-8000-000000000001";

const nothingWritten = async f => {
  const read = await Promise.all(["saldo_card_requests", "saldo_accounts"].map(table =>
    f.admin.from(table).select("id", { count: "exact", head: true }).eq("restaurant_id", f.restaurant.id)));
  const failed = read.find(r => r.error);
  if (failed) return `the card requests could not be read: ${failed.error.message}`;
  return read.every(r => r.count === 0) || `a refused step wrote ${read.map(r => r.count).join("/")} request(s)/account(s)`;
};

export function saldoLostCardCases() {
  const to = path => ({ method: "POST", path, effect: nothingWritten });
  const find = { ...to("/api/saldo/card/find"), body: { proof: "folio", value: "999999" } };
  const freeze = { ...to("/api/saldo/card/freeze"), body: { accountId: NOBODY, reason: "Reported lost", key: "api-gate-saldo-freeze-1" } };
  const ask = { ...to("/api/saldo/card/request"), body: { accountId: NOBODY, action: "reissue", fundingId: NOBODY, reason: "Showed the receipt", key: "api-gate-saldo-ask-1" } };
  const decide = { ...to("/api/saldo/card/decide"), body: { requestId: NOBODY, approve: true } };
  return [
    { ...find, name: "POST /api/saldo/card/find (a receipt nobody has)", as: "manager", expect: [404], expectError: NOT_FOUND },
    { ...find, name: "POST /api/saldo/card/find (no proof)", as: "owner", body: { proof: "name", value: "Ana" }, expect: [400], expectError: PROOF },
    { ...freeze, name: "POST /api/saldo/card/freeze (a balance nobody has)", as: "manager", expect: [404], expectError: NOT_FOUND },
    { ...ask, name: "POST /api/saldo/card/request (a balance nobody has)", as: "manager", expect: [404], expectError: NOT_FOUND },
    { ...decide, name: "POST /api/saldo/card/decide (a request nobody made)", as: "owner", expect: [404], expectError: NO_REQUEST },
    ...[find, freeze, ask, decide].map(step =>
      ({ ...step, name: `POST ${step.path} (a cashier handles no lost card)`, as: "cashier", expect: [403], expectError: FORBIDDEN })),
  ];
}
