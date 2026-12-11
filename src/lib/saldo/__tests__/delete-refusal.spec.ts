import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const locale = vi.hoisted(() => ({ value: "en" as "en" | "es" }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => locale.value }));

import { saldoBlocksCardDelete } from "../delete-refusal";

const blocked = { message: "saldo_refused:card_has_balance" };

describe("a card delete refused because the card still holds saldo", () => {
  it("answers 409 with the restaurant's message, in its language", async () => {
    locale.value = "en";
    const staff = await saldoBlocksCardDelete(blocked, "staff");
    expect(staff?.status).toBe(409);
    expect((await staff!.json()).error).toMatch(/still holds prepaid balance/);
    locale.value = "es";
    const es = await saldoBlocksCardDelete(blocked, "staff");
    expect((await es!.json()).error).toMatch(/todavía tiene saldo prepagado/);
  });

  it("answers the card's own phone with a message written for the diner", async () => {
    locale.value = "en";
    const diner = await saldoBlocksCardDelete(blocked, "diner");
    expect(diner?.status).toBe(409);
    expect((await diner!.json()).error).toMatch(/Spend the balance first/);
  });

  it("leaves every other failure to the route, which still reports it as one", async () => {
    expect(await saldoBlocksCardDelete({ message: "connection reset" }, "staff")).toBeNull();
    expect(await saldoBlocksCardDelete({ message: "saldo_refused:restaurant_has_balance" }, "staff")).toBeNull();
    expect(await saldoBlocksCardDelete(null, "diner")).toBeNull();
  });

  it("is asked by both routes that delete a loyalty card, before their generic 500", () => {
    const staff = readFileSync("src/app/api/loyalty/lookup/route.ts", "utf8");
    const del = staff.slice(staff.indexOf("export async function DELETE"));
    expect(del.indexOf('saldoBlocksCardDelete(error, "staff")')).toBeGreaterThan(0);
    expect(del.indexOf('saldoBlocksCardDelete(error, "staff")')).toBeLessThan(del.indexOf('apiError("apiErr.generic", 500)'));
    const diner = readFileSync("src/app/api/rewards/route.ts", "utf8");
    expect(diner).toContain('(await saldoBlocksCardDelete(writeError, "diner")) ?? await apiError("apiErr.generic", 500)');
  });
});
