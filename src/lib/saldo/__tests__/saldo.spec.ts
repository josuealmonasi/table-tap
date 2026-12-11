import { describe, expect, it, vi } from "vitest";
import type { SaldoDb } from "../call";
import { callSaldo } from "../call";
import { configureSaldo, freezeAccount, reissueCard, unfreezeAccount } from "../controls";
import { debit, reserveLoad, saldoAvailable } from "../ledger";
import { saldoRefusal } from "../refusal";
import { can, type PlanLimits } from "@/lib/plan";

function fakeDb(answer: { data?: unknown; error?: { message: string } | null }) {
  const rpc = vi.fn().mockResolvedValue({ data: answer.data ?? null, error: answer.error ?? null });
  return { db: { rpc } as unknown as SaldoDb, rpc };
}

describe("saldoRefusal", () => {
  it("names a refusal the database raised", () => {
    expect(saldoRefusal({ message: "saldo_refused:cap_card_24h" })).toBe("cap_card_24h");
    expect(saldoRefusal({ message: "ERROR: saldo_refused:frozen (P0001)" })).toBe("frozen");
  });

  it("never guesses: an unknown code or another failure is not a refusal", () => {
    expect(saldoRefusal({ message: "saldo_refused:made_up" })).toBeNull();
    expect(saldoRefusal({ message: "duplicate key value violates unique constraint" })).toBeNull();
    expect(saldoRefusal(null)).toBeNull();
  });
});

describe("callSaldo", () => {
  it("answers data, a refusal, or an error — and an empty answer is an error", async () => {
    expect(await callSaldo(fakeDb({ data: { ok: 1 } }).db, "f", {})).toEqual({ ok: true, data: { ok: 1 } });
    expect(await callSaldo(fakeDb({ error: { message: "saldo_refused:insufficient" } }).db, "f", {}))
      .toEqual({ ok: false, refusal: "insufficient" });
    expect(await callSaldo(fakeDb({ error: { message: "connection reset" } }).db, "f", {}))
      .toEqual({ ok: false, refusal: null, error: "connection reset" });
    expect(await callSaldo(fakeDb({ data: null }).db, "saldo_balance_v1", {}))
      .toEqual({ ok: false, refusal: null, error: "saldo_balance_v1 answered nothing" });
  });
});

describe("the adapters send every parameter the SQL signature requires", () => {
  it("reserves a till load with its cashier and expiry", async () => {
    const { db, rpc } = fakeDb({ data: { reservation_id: "r" } });
    await reserveLoad(db, "rest", { accountId: "acc", amountCents: 50000, channel: "cash", cashierId: "u1",
      expiresAt: "2026-12-10T12:00:00Z" }, "key-12345");
    expect(rpc).toHaveBeenCalledWith("saldo_reserve_load_v1", { p_restaurant: "rest", p_account: "acc",
      p_amount_cents: 50000, p_channel: "cash", p_cashier: "u1", p_expires_at: "2026-12-10T12:00:00Z",
      p_client_key: "key-12345" });
  });

  it("debits with the credential digest, the hold and the sale it pays", async () => {
    const { db, rpc } = fakeDb({ data: { entry_id: "e" } });
    await debit(db, "rest", { accountId: "acc", credentialDigest: "d".repeat(64), amountCents: 1200, holdId: null,
      source: { type: "payment", ref: "p1" }, actor: null }, "key-12345");
    expect(rpc).toHaveBeenCalledWith("saldo_debit_v1", { p_restaurant: "rest", p_account: "acc",
      p_digest: "d".repeat(64), p_amount_cents: 1200, p_hold: null, p_source_type: "payment", p_source_ref: "p1",
      p_actor: null, p_client_key: "key-12345" });
  });

  it("sends the staff ids the SQL checks, and two of them for a reissue", async () => {
    const { db, rpc } = fakeDb({ data: { status: "frozen" } });
    await freezeAccount(db, "rest", "acc", "mgr", "lost", "key-12345");
    expect(rpc).toHaveBeenLastCalledWith("saldo_freeze_v1", { p_restaurant: "rest", p_account: "acc", p_actor: "mgr",
      p_reason: "lost", p_client_key: "key-12345" });
    await unfreezeAccount(db, "rest", "acc", "mgr", "own", "found", "key-12345");
    expect(rpc).toHaveBeenLastCalledWith("saldo_unfreeze_v1", { p_restaurant: "rest", p_account: "acc", p_actor: "mgr",
      p_approver: "own", p_reason: "found", p_client_key: "key-12345" });
    await reissueCard(db, "rest", { accountId: "acc", actorId: "mgr", approverId: "own", evidenceRef: "F-1",
      reason: "lost" }, "key-12345");
    expect(rpc).toHaveBeenLastCalledWith("saldo_reissue_card_v1", { p_restaurant: "rest", p_account: "acc",
      p_actor: "mgr", p_approver: "own", p_evidence_ref: "F-1", p_reason: "lost", p_client_key: "key-12345" });
    await configureSaldo(db, "rest", "own", true, null, "key-12345");
    expect(rpc).toHaveBeenLastCalledWith("saldo_configure_v1", { p_restaurant: "rest", p_actor: "own",
      p_enabled: true, p_caps: null, p_client_key: "key-12345" });
  });

  it("reads availability as off unless the database says exactly true", async () => {
    expect(await saldoAvailable(fakeDb({ data: true }).db, "rest")).toBe(true);
    expect(await saldoAvailable(fakeDb({ data: null }).db, "rest")).toBe(false);
    expect(await saldoAvailable(fakeDb({ error: { message: "down" } }).db, "rest")).toBe(false);
  });
});

describe("the plan flag", () => {
  it("is off unless the tier's row says it is on", () => {
    const tier = { plan: "casa", rank: 3, monthly_price: 0, order_fee: 0, max_tables: null, max_staff: null,
      max_menus: null, max_items: null, allows_dine_in: true, allows_promotions: true, allows_coupons: true,
      allows_staff_discounts: true } as PlanLimits;
    expect(can(tier, "saldo")).toBe(false);
    expect(can({ ...tier, allows_saldo: true }, "saldo")).toBe(true);
  });
});
