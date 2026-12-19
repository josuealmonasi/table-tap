import { expect, it } from "vitest";
import { SALDO_TERMS_TEXT, SALDO_TERMS_VERSION, saldoTermsHash } from "@/lib/legal/saldo-terms";
import { SALDO_PILOT_CAPS } from "@/lib/saldo/types";

it("changes its version whenever its text changes", () => {
  // The hash is kept with every acceptance. Changing the text? Raise the version, then update both here.
  expect([SALDO_TERMS_VERSION, saldoTermsHash()]).toEqual(["saldo-2026-12-19", "b09982913244407340eb0933258332f954f48707421d0f642ec15b7ea89cd672"]);
});

it("states the limits the database enforces", () => {
  const pesos = (cents: number): string => `$${(cents / 100).toLocaleString("en-US")}`;
  expect(SALDO_TERMS_TEXT).toContain(`Cada recarga es de ${pesos(SALDO_PILOT_CAPS.max_load_cents)} como máximo`);
  expect(SALDO_TERMS_TEXT).toContain(`hasta ${pesos(SALDO_PILOT_CAPS.max_balance_cents)}`);
});

it("says who can spend it, and never that it cannot be returned", () => {
  expect(SALDO_TERMS_TEXT).toContain("Quien tenga esta tarjeta o una copia de su código puede gastar el saldo.");
  expect(SALDO_TERMS_TEXT).not.toMatch(/no se devuelve en efectivo/);
});
