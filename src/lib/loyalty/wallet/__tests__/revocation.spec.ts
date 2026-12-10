import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { exportPKCS8, generateKeyPair } from "jose";

// A reissued code must cut off every wallet copy of the old one: the old
// Apple token stops verifying, its registration is refused, and the old Google
// object is retired without a barcode while the new code goes nowhere.
const db = vi.hoisted(() => ({
  tables: {} as Record<string, unknown>,
  updates: [] as { table: string; values: Record<string, unknown> }[],
  rpcs: [] as string[],
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const query = (table: string) => {
      const chain: Record<string, unknown> = {};
      const answer = () => Promise.resolve({ data: db.tables[table] ?? null, error: null });
      for (const name of ["select", "eq", "or", "limit", "in", "delete"]) chain[name] = () => chain;
      chain.update = (values: Record<string, unknown>) => { db.updates.push({ table, values }); return chain; };
      chain.maybeSingle = () => {
        const rows = db.tables[table];
        return Promise.resolve({ data: Array.isArray(rows) ? rows[0] ?? null : rows ?? null, error: null });
      };
      chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => answer().then(resolve, reject);
      return chain;
    };
    return { from: query, rpc: (name: string) => { db.rpcs.push(name); return Promise.resolve({ data: "created", error: null }); } };
  },
}));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "test", isRateLimited: async () => false }));

import { authorizedPass } from "../passkit";
import { applePassToken, tokenHash } from "../token";
import { syncWalletPasses } from "../updates";
import type { AppleWalletConfig } from "../config";
import { POST as register } from "@/app/api/passkit/v1/devices/[device]/registrations/[passType]/[serial]/route";
import { CARD_ID, CODE, RESTAURANT_ID, throwawayApple } from "./wallet-fixture";

const OLD = "a".repeat(64);
const NEW = "b".repeat(64);
const PASS_TYPE = "pass.test.tabletap";
const apple: AppleWalletConfig = {
  teamId: "TEAM123456", passTypeId: PASS_TYPE, p12: Buffer.alloc(0), p12Password: "x", wwdrPem: "x", tokenSecret: "s".repeat(40),
};
const oldToken = applePassToken(apple.tokenSecret, CARD_ID, OLD);
const newToken = applePassToken(apple.tokenSecret, CARD_ID, NEW);
const withToken = (token: string, body?: object) => new NextRequest("https://tabletap.test/api/passkit/v1/x", {
  method: body ? "POST" : "GET", headers: { authorization: `ApplePass ${token}`, "content-type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

/** The card after `loyalty_reissue_card`, as the revoke trigger leaves its pass. */
function afterReissue(appleHash: string | null) {
  db.tables = {
    loyalty_cards: { credential_digest: NEW, id: CARD_ID, goal: 8, steps: null, round_no: 0, code: CODE },
    wallet_passes: [{
      card_id: CARD_ID, restaurant_id: RESTAURANT_ID, apple_token_hash: appleHash, credential_digest: NEW,
      generation: 1, google_object: false, google_retired: [0], locale: "es", changed_at: "2026-12-10T00:00:00.000Z",
    }],
    wallet_registrations: [],
  };
}

beforeEach(() => { db.updates = []; db.rpcs = []; });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("a reissued code revokes the old Apple pass", () => {
  it("binds the token to the code generation", () => {
    expect(oldToken).not.toBe(newToken);
  });

  it("refuses the old token even if the stored hash were still its own", async () => {
    afterReissue(tokenHash(oldToken));
    expect(await authorizedPass(withToken(oldToken), CARD_ID, apple)).toBeNull();
  });

  it("refuses any token once the reissue cleared the hash, and accepts the re-added pass", async () => {
    afterReissue(null);
    expect(await authorizedPass(withToken(newToken), CARD_ID, apple)).toBeNull();
    afterReissue(tokenHash(newToken));
    expect((await authorizedPass(withToken(newToken), CARD_ID, apple))?.credentialDigest).toBe(NEW);
  });

  it("answers 401 to the old pass registering again, without reaching the database function", async () => {
    const a = throwawayApple();
    vi.stubEnv("APPLE_TEAM_ID", apple.teamId);
    vi.stubEnv("APPLE_PASS_TYPE_ID", PASS_TYPE);
    vi.stubEnv("APPLE_PASS_P12", a.p12.toString("base64"));
    vi.stubEnv("APPLE_PASS_P12_PASSWORD", a.password);
    vi.stubEnv("APPLE_WWDR_PEM", a.wwdrPem);
    vi.stubEnv("WALLET_TOKEN_SECRET", apple.tokenSecret);
    afterReissue(null);
    const res = await register(withToken(oldToken, { pushToken: "0123456789abcdef" }),
      { params: Promise.resolve({ device: "device-1", passType: PASS_TYPE, serial: CARD_ID }) });
    expect(res.status).toBe(401);
    expect(db.rpcs).toEqual([]);
  });
});

describe("a reissued code retires the old Google object", () => {
  it("rewrites generation 0 as inactive with no barcode, and writes the new code nowhere", async () => {
    const { privateKey } = await generateKeyPair("RS256", { extractable: true });
    const google = { issuerId: "3388000000012345678", account: { client_email: "w@test.iam.gserviceaccount.com", private_key: await exportPKCS8(privateKey) } };
    const calls: { method: string; url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? "GET", url, body: String(init.body ?? "") });
      return url.includes("oauth2")
        ? new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }))
        : new Response("{}", { status: 200 });
    });
    afterReissue(null);
    await syncWalletPasses(RESTAURANT_ID, CARD_ID, null, google);

    const writes = calls.filter(c => c.url.includes("walletobjects"));
    expect(writes).toHaveLength(1);
    expect(writes[0].method).toBe("PUT");
    expect(writes[0].url).toContain(encodeURIComponent(`${google.issuerId}.tabletap-c-${CARD_ID}-g0`));
    const body = JSON.parse(writes[0].body);
    expect(body.state).toBe("INACTIVE");
    expect(body.barcode).toBeUndefined();
    expect(calls.some(c => c.body.includes(CODE))).toBe(false);
    // The retired generation is cleared once Google took it.
    expect(db.updates.find(u => u.table === "wallet_passes")?.values.google_retired).toEqual([]);
  });
});
