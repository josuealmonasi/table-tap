import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetRedeemRequest, redeemRequest } from "@/lib/loyalty/redeem-request";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());
it("keeps the displayed round, step and key through a lost response and a new caller", async () => {
  const original = await redeemRequest("CARD", 0, 2);
  expect(await redeemRequest("CARD", 0, 2)).toEqual(original);
  expect((await redeemRequest("CARD", 1, 2)).requestKey).not.toBe(original.requestKey);
  expect((await redeemRequest("CARD", 0, 4)).requestKey).not.toBe(original.requestKey);
});

it("migrates a legacy retry without storing the bearer in the new key", async () => {
  const code = "K7QM3XW9K7P2";
  const legacySlot = `tt-loyalty-redeem:${code}:0:2`;
  localStorage.setItem(legacySlot, "pending");
  const write = vi.spyOn(localStorage, "setItem");
  expect(await redeemRequest(code, 0, 2)).toEqual({ code, round: 0, step: 2, requestKey: "pending" });
  expect(write).toHaveBeenCalledWith(expect.stringMatching(/^tt-loyalty-redeem:[a-f0-9]{64}:0:2$/), "pending");
  expect(localStorage.getItem(legacySlot)).toBeNull();
});

it("forgets only an answered handover, without erasing another tab's key", async () => {
  const original = await redeemRequest("CARD", 0, 2);
  await forgetRedeemRequest({ ...original, requestKey: "another-tab" });
  expect(await redeemRequest("CARD", 0, 2)).toEqual(original);
  await forgetRedeemRequest(original);
  expect((await redeemRequest("CARD", 0, 2)).requestKey).not.toBe(original.requestKey);
});
it("does not send a new handover when its retry key cannot be saved", async () => {
  vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
  await expect(redeemRequest("CARD", 0, 2)).rejects.toThrow("full");
});
