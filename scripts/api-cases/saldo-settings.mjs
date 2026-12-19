const path = "/api/saldo/settings", key = "apicheck-saldo-settings";

// Every request here is refused: a Saldo switched on cannot be undone on the
// demo (its audit rows are never deleted). Switching it on is in `pnpm sql`.
export function saldoSettingsCases() {
  return [
    { name: "POST /api/saldo/settings (outside the pilot it cannot be switched on)", as: "owner", method: "POST", path,
      body: { enabled: true, key }, expect: [409], expectError: /piloto|pilot/i },
    { name: "POST /api/saldo/settings (a limit out of range refused)", as: "owner", method: "POST", path,
      body: { enabled: false, caps: { max_load_cents: 1.5 }, key }, expect: [400], expectError: /límites|limits/i },
    { name: "POST /api/saldo/settings (a manager refused)", as: "manager", method: "POST", path,
      body: { enabled: false, key }, expect: [403] },
  ];
}
