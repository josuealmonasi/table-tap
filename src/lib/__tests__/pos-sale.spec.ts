import { describe, expect, it, vi } from "vitest";
import { existingTicket } from "@/lib/pos-sale";
import { orderCode } from "@/lib/types";
import { orderRequestScope } from "@/lib/order-request";
import type { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));

const dbWith = (row: { id: string; total: string; paid?: boolean; status?: string } | null) => {
  const asked: unknown[][] = [];
  const query = {
    select: () => query,
    eq: (...a: unknown[]) => (asked.push(a), query),
    maybeSingle: async () => ({ data: row, error: null }),
  };
  return { db: { from: () => query, rpc: async () => ({ error: null, data: row && {
    outcome: "settled", settled: true, repeat: true, orderId: row.id, total: Number(row.total), handedOver: row.status === "completed",
  } }) } as never, asked };
};

describe("a sale the till sends twice", () => {
  it("answers with the ticket it already rang, marked as a repeat", async () => {
    const id = "6b1f0c2e-0000-4000-8000-000000000001";
    const { db, asked } = dbWith({ id, total: "125.50", paid: true, status: "completed" });
    const res = await existingTicket(db, "ref-1", "r");
    expect(asked).toEqual([["pos_ref", "ref-1"], ["restaurant_id", "r"]]);
    expect(await res?.json()).toEqual({ orderId: id, code: orderCode(id), total: 125.5, outcome: "settled", settled: true, repeat: true, handedOver: true });
  });

  it("answers nothing when there is no such sale, so it gets rung", async () => {
    expect(await existingTicket(dbWith(null).db, "ref-2", "r")).toBeNull();
  });
});

it("W1.2 refuses an unsettled repeat", async () => {
  const { db } = dbWith({ id: "id", total: "100", paid: false, status: "pending_payment" });
  const response = await existingTicket(db, "ref", "restaurant");
  expect(response?.status).toBe(409);
});
it("W1.3 scopes the retry lookup to its restaurant", async () => {
  const { db, asked } = dbWith(null);
  await existingTicket(db, "ref", "restaurant");
  expect(asked).toContainEqual(["restaurant_id", "restaurant"]);
});

it("never acknowledges a pending ticket even if its paid flag is inconsistent", async () => {
  const { db } = dbWith({ id: "id", total: "100", paid: true, status: "pending_payment" });
  expect((await existingTicket(db, "ref", "restaurant"))?.status).toBe(409);
});

vi.mock("@/lib/api-error", async original => {
  const { apiError } = await original<typeof import("@/lib/api-error")>();
  return {
    apiError: (key: string, status: number, vars?: Record<string, string | number>, extra?: Record<string, unknown>) =>
      key === "apiErr.retryConflict" ? Promise.resolve(Response.json({ error: key }, { status })) : apiError(key, status, vars, extra),
  };
});

const body = { method: "account" as const, accountId: "tab", items: [{ itemId: "milk", name: "Milk", price: 100, emoji: "", qty: 1, mods: {} }] };
function db(scope: string | null = orderRequestScope("pos-account", body)) {
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ error: null,
    data: { id: "ticket", total: 100, currency: "MXN", status: "received", paid: false,
      account_id: "tab", charged_at: "now", request_scope: scope } }) };
  return { from: () => q, rpc: async () => ({ error: null, data: {
    outcome: "settled", settled: true, repeat: true, orderId: "ticket", total: 100, currency: "MXN", onAccount: { name: "Customer" },
  } }) } as unknown as ReturnType<typeof createAdminClient>;
}

it.each([
  { ...body, accountId: "other" }, { ...body, items: [{ ...body.items[0], qty: 2 }] },
])("an account reference cannot answer with another account or meal", async changed => {
  const response = await existingTicket(db(), "ref", "restaurant", changed);
  expect(response?.status).toBe(409);
  expect(await response?.json()).toEqual({ error: "apiErr.retryConflict" });
});

it("an unchanged account sale recovers its saved ticket", async () => {
  const response = await existingTicket(db(), "ref", "restaurant", body);
  expect(await response?.json()).toMatchObject({ orderId: "ticket", repeat: true, settled: true });
});

it("a sale rung before the deploy, with no saved request, replays on its account", async () => {
  // The tills in production forget a reference on a 409; refusing this
  // unchanged retry rang the MX$100 account sale a second time.
  const response = await existingTicket(db(null), "ref", "restaurant", body);
  expect(await response?.json()).toMatchObject({ orderId: "ticket", repeat: true });
  // Another account is still refused, as it was before the request was saved.
  expect((await existingTicket(db(null), "ref", "restaurant", { ...body, accountId: "other" }))?.status).toBe(409);
});
