import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Unconfigured, nothing may reach the database or the network: both throw.
const adminCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => { adminCalls.count++; throw new Error("the database was reached"); },
}));
// Run `after()` work at once, so the hook's detached task is observable here.
vi.mock("next/server", async importOriginal => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (task: () => unknown) => { void task(); },
}));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "es" }));
vi.mock("@/lib/rate-limit", () => ({
  clientKey: () => "test",
  isRateLimited: async () => { throw new Error("the rate limiter was reached"); },
}));

import { appleWalletConfig, configuredWallets, googleWalletConfig } from "../config";
import { walletOffer } from "../card";
import { walletCardChanged } from "../updates";
import { GET as appleGet } from "@/app/api/rewards/wallet/apple/route";
import { GET as googleGet } from "@/app/api/rewards/wallet/google/route";
import { POST as walletSwitch } from "@/app/api/loyalty/wallet/route";
import { POST as register, DELETE as unregister } from "@/app/api/passkit/v1/devices/[device]/registrations/[passType]/[serial]/route";
import { GET as serials } from "@/app/api/passkit/v1/devices/[device]/registrations/[passType]/route";
import { GET as latestPass } from "@/app/api/passkit/v1/passes/[passType]/[serial]/route";
import { POST as log } from "@/app/api/passkit/v1/log/route";
import { CARD_ID, RESTAURANT_ID, throwawayApple } from "./wallet-fixture";

const APPLE = ["APPLE_TEAM_ID", "APPLE_PASS_TYPE_ID", "APPLE_PASS_P12", "APPLE_PASS_P12_PASSWORD", "APPLE_WWDR_PEM", "WALLET_TOKEN_SECRET"];
const GOOGLE = ["GOOGLE_WALLET_ISSUER_ID", "GOOGLE_WALLET_SA_JSON"];
const PASS_TYPE = "pass.test.tabletap";

function configureApple() {
  const apple = throwawayApple();
  vi.stubEnv("APPLE_TEAM_ID", "TEAM123456");
  vi.stubEnv("APPLE_PASS_TYPE_ID", PASS_TYPE);
  vi.stubEnv("APPLE_PASS_P12", apple.p12.toString("base64"));
  vi.stubEnv("APPLE_PASS_P12_PASSWORD", apple.password);
  vi.stubEnv("APPLE_WWDR_PEM", Buffer.from(apple.wwdrPem).toString("base64"));
  vi.stubEnv("WALLET_TOKEN_SECRET", "x".repeat(40));
}

const request = (path: string, method = "GET", body?: object) => new NextRequest(`https://tabletap.test${path}`, {
  method, headers: { authorization: "ApplePass abcdefghijklmnopqrstuvwxyz", "content-type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

beforeEach(() => {
  for (const name of [...APPLE, ...GOOGLE]) vi.stubEnv(name, "");
  adminCalls.count = 0;
});
afterEach(() => vi.unstubAllEnvs());

describe("wallets stay off until every credential is set", () => {
  it("reports neither wallet with no variables", () => {
    expect(configuredWallets()).toEqual({ apple: false, google: false });
  });

  it.each(APPLE)("keeps Apple off while %s is missing", missing => {
    configureApple();
    expect(appleWalletConfig()).not.toBeNull();
    vi.stubEnv(missing, "");
    expect(appleWalletConfig()).toBeNull();
  });

  it("keeps Google off without a readable service account", () => {
    vi.stubEnv("GOOGLE_WALLET_ISSUER_ID", "3388000000012345678");
    vi.stubEnv("GOOGLE_WALLET_SA_JSON", "{not json");
    expect(googleWalletConfig()).toBeNull();
    vi.stubEnv("GOOGLE_WALLET_SA_JSON", JSON.stringify({ client_email: "a@b.c", private_key: "-----BEGIN PRIVATE KEY-----\n" }));
    expect(googleWalletConfig()).not.toBeNull();
    vi.stubEnv("GOOGLE_WALLET_ISSUER_ID", "");
    expect(googleWalletConfig()).toBeNull();
  });

  it("offers no wallet to a diner without reading the database", async () => {
    expect(await walletOffer(RESTAURANT_ID)).toEqual({ apple: false, google: false });
    expect(adminCalls.count).toBe(0);
  });
});

describe("every wallet route is a 404 with nothing behind it while unconfigured", () => {
  const params = <T,>(value: T) => ({ params: Promise.resolve(value) });
  const serial = { device: "device-1", passType: PASS_TYPE, serial: CARD_ID };
  it.each([
    ["GET /api/rewards/wallet/apple", () => appleGet(request("/api/rewards/wallet/apple?view=" + "a".repeat(32)))],
    ["GET /api/rewards/wallet/google", () => googleGet(request("/api/rewards/wallet/google?view=" + "a".repeat(32)))],
    ["POST /api/loyalty/wallet", () => walletSwitch(request("/api/loyalty/wallet", "POST", { enabled: true }))],
    ["POST registration", () => register(request("/api/passkit/v1/x", "POST", { pushToken: "abcdef0123456789" }), params(serial))],
    ["DELETE registration", () => unregister(request("/api/passkit/v1/x", "DELETE"), params(serial))],
    ["GET updated serials", () => serials(request("/api/passkit/v1/x"), params({ device: "device-1", passType: PASS_TYPE }))],
    ["GET latest pass", () => latestPass(request("/api/passkit/v1/x"), params({ passType: PASS_TYPE, serial: CARD_ID }))],
    ["POST log", () => log(request("/api/passkit/v1/log", "POST", { logs: ["x"] }))],
  ])("%s", async (_name, call) => {
    const res = await call();
    expect(res.status).toBe(404);
    expect(adminCalls.count).toBe(0);
  });

  it("answers 404 to another pass type even when Apple is configured", async () => {
    configureApple();
    const res = await latestPass(request("/api/passkit/v1/x"), params({ passType: "pass.someone.else", serial: CARD_ID }));
    expect(res.status).toBe(404);
    expect(adminCalls.count).toBe(0);
  });
});

describe("the update hook", () => {
  it("does nothing at all while no wallet is configured", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(() => walletCardChanged(RESTAURANT_ID, CARD_ID)).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(adminCalls.count).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("never throws into the stamp when the wallet push fails", async () => {
    configureApple();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => walletCardChanged(RESTAURANT_ID, CARD_ID)).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 10));
    // The mocked database throws; the hook swallowed it and said so.
    expect(adminCalls.count).toBe(1);
    expect(errors).toHaveBeenCalledWith("wallet update failed");
    errors.mockRestore();
  });
});
