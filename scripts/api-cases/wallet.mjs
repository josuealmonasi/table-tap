// Wallet passes (2026-12-10): built, but off until the owner adds the Apple
// and Google credentials (docs/wallet-setup.md). The dev server has none, so
// every wallet route's correct answer is the 404 of a route that does not
// exist yet — and the Lealtad switch must not move behind it.
const CARD = "00000000-0000-4000-8000-000000000000";
const PASS_TYPE = "pass.shop.tabletap.visits";
const VIEW = "0".repeat(32);
const NOT_FOUND = /No encontrado|Not found/;
const passAuth = { authorization: "ApplePass abcdefghijklmnopqrstuvwxyz012345" };

export function walletCases() {
  return [
    { name: "GET  /api/rewards/wallet/apple (unconfigured: no pass)", as: "diner", method: "GET",
      path: `/api/rewards/wallet/apple?view=${VIEW}`, expect: [404], expectError: NOT_FOUND },
    { name: "GET  /api/rewards/wallet/google (unconfigured: no save link)", as: "diner", method: "GET",
      path: `/api/rewards/wallet/google?view=${VIEW}`, expect: [404], expectError: NOT_FOUND },
    { name: "POST /api/loyalty/wallet (unconfigured: the switch does not move)", as: "owner", method: "POST",
      path: "/api/loyalty/wallet", body: { enabled: true }, expect: [404], expectError: NOT_FOUND,
      effect: async f => {
        const { data, error } = await f.admin.from("loyalty_programs").select("wallet_enabled").eq("restaurant_id", f.restaurant.id);
        if (error) return `the switch could not be read: ${error.message}`;
        return (data ?? []).every(r => r.wallet_enabled === false) || "the wallet switch turned on with no wallet configured";
      } },
    { name: "POST /api/passkit/v1/devices/…/registrations/…/… (unconfigured)", as: "diner", method: "POST",
      path: `/api/passkit/v1/devices/api-gate-device/registrations/${PASS_TYPE}/${CARD}`, headers: passAuth,
      body: { pushToken: "0123456789abcdef0123456789abcdef" }, expect: [404] },
    { name: "DELETE /api/passkit/v1/devices/…/registrations/…/… (unconfigured)", as: "diner", method: "DELETE",
      path: `/api/passkit/v1/devices/api-gate-device/registrations/${PASS_TYPE}/${CARD}`, headers: passAuth, expect: [404] },
    { name: "GET  /api/passkit/v1/devices/…/registrations/… (unconfigured)", as: "diner", method: "GET",
      path: `/api/passkit/v1/devices/api-gate-device/registrations/${PASS_TYPE}?passesUpdatedSince=0`, expect: [404] },
    { name: "GET  /api/passkit/v1/passes/…/… (unconfigured)", as: "diner", method: "GET",
      path: `/api/passkit/v1/passes/${PASS_TYPE}/${CARD}`, headers: passAuth, expect: [404] },
    { name: "POST /api/passkit/v1/log (unconfigured)", as: "diner", method: "POST",
      path: "/api/passkit/v1/log", body: { logs: ["api gate"] }, expect: [404] },
  ];
}
