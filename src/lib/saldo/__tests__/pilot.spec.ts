import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readCaps, SALDO_CAP_BOUNDS, SALDO_CAP_KEYS } from "../caps";
import { saldoPilotAllows } from "../pilot";
import { SALDO_PILOT_CAPS } from "../types";

const restaurant = "123e4567-e89b-42d3-a456-426614174000";

describe("the Saldo pilot list", () => {
  it("allows nobody when unset, empty, malformed or wildcarded", () => {
    for (const value of [undefined, "", " ", ",", "bad", "*", `*,${restaurant}`, `${restaurant},bad`, `${restaurant},`]) {
      expect(saldoPilotAllows(restaurant, value), String(value)).toBe(false);
    }
  });
  it("allows only a listed restaurant", () => {
    const list = ` ${restaurant.toUpperCase()}, 223e4567-e89b-42d3-a456-426614174000 `;
    expect(saldoPilotAllows(restaurant, list)).toBe(true);
    expect(saldoPilotAllows("323e4567-e89b-42d3-a456-426614174000", list)).toBe(false);
  });
});

describe("the Saldo limits", () => {
  it("are the ones the database checks", () => {
    const sql = readFileSync("supabase/schema.sql", "utf8");
    for (const key of SALDO_CAP_KEYS) {
      expect(sql).toContain(`default ${SALDO_PILOT_CAPS[key]} check (${key} between ${SALDO_CAP_BOUNDS[key].join(" and ")})`);
    }
  });
  it("are read whole, in range, and with one top-up within the balance", () => {
    expect(readCaps(SALDO_PILOT_CAPS)).toEqual(SALDO_PILOT_CAPS);
    for (const wrong of [{ max_load_cents: 99 }, { max_load_cents: 1000.5 }, { cashier_max_loads_24h_count: 501 },
      { max_balance_cents: 50_000 }, { venue_max_exposure_cents: "5000000" }, { extra: 1 }]) {
      expect(readCaps({ ...SALDO_PILOT_CAPS, ...wrong }), JSON.stringify(wrong)).toBeNull();
    }
    for (const wrong of [null, [], {}, { max_load_cents: 1000 }]) expect(readCaps(wrong)).toBeNull();
  });
});
