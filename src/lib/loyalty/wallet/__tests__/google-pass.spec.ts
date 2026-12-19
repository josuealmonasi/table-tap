import { exportPKCS8, generateKeyPair, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { GOOGLE_SAVE_URL, googleLoyaltyClass, googleLoyaltyObject, googleObjectId, googleRetiredObject, googleSaveUrl } from "../google-pass";
import { rewardsLink } from "@/lib/loyalty/code";
import { CARD_ID, CODE, formattedCode, ORIGIN, RESTAURANT_ID, walletCard } from "./wallet-fixture";

const ISSUER = "3388000000012345678";

async function throwawayAccount() {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  return {
    publicKey,
    config: { issuerId: ISSUER, account: { client_email: "wallet@test.iam.gserviceaccount.com", private_key: await exportPKCS8(privateKey) } },
  };
}

describe("the Google Wallet pass", () => {
  it("signs a save link that names the object by id only", async () => {
    const { publicKey, config } = await throwawayAccount();
    const now = Date.now();
    const url = await googleSaveUrl(config, googleObjectId(ISSUER, CARD_ID, 0), ORIGIN, now);
    expect(url.startsWith(GOOGLE_SAVE_URL)).toBe(true);
    const jwt = url.slice(GOOGLE_SAVE_URL.length);
    const { payload, protectedHeader } = await jwtVerify(jwt, publicKey, { audience: "google", issuer: config.account.client_email });
    expect(protectedHeader.alg).toBe("RS256");
    expect(payload.typ).toBe("savetowallet");
    expect(payload.origins).toEqual([ORIGIN]);
    expect(payload.payload).toEqual({ loyaltyObjects: [{ id: `${ISSUER}.tabletap-c-${CARD_ID}-g0` }] });
    // It lands in browser history, so it expires: five minutes after it was made.
    expect(payload.iat).toBe(Math.floor(now / 1000));
    expect(payload.exp).toBe(Math.floor(now / 1000) + 300);
    expect(url).not.toContain(CODE);
    expect(Buffer.from(jwt.split(".")[1], "base64url").toString()).not.toContain(CODE);
  });

  it("puts the card's link in the barcode and its label, never its code, where people read", () => {
    const object = googleLoyaltyObject(walletCard(), ISSUER, 0);
    expect(object.classId).toBe(`${ISSUER}.tabletap-r-${RESTAURANT_ID}`);
    const barcode = object.barcode as { type: string; value: string; alternateText: string };
    expect(barcode).toEqual({ type: "QR_CODE", value: rewardsLink(ORIGIN, CODE), alternateText: "1F0C2D3E" });
    const visible = JSON.stringify({ ...object, barcode: { ...barcode, value: "" } });
    expect(visible).not.toContain(CODE);
    expect(visible).not.toContain(formattedCode(CODE));
    expect(object.loyaltyPoints).toEqual({ label: "Visitas", balance: { string: "3 / 8" } });
  });

  it("gives each code generation its own object, and retires an old one with no barcode", () => {
    expect(googleObjectId(ISSUER, CARD_ID, 1)).not.toBe(googleObjectId(ISSUER, CARD_ID, 0));
    expect(googleObjectId(ISSUER, CARD_ID, 1)).not.toContain(CODE);
    const retired = googleRetiredObject(ISSUER, RESTAURANT_ID, CARD_ID, 0, "1F0C2D3E");
    expect(retired).toEqual({
      id: `${ISSUER}.tabletap-c-${CARD_ID}-g0`, classId: `${ISSUER}.tabletap-r-${RESTAURANT_ID}`,
      state: "INACTIVE", accountId: "1F0C2D3E", accountName: "1F0C2D3E",
    });
  });

  it("names the restaurant's class with a logo Google can fetch", () => {
    const loyaltyClass = googleLoyaltyClass(walletCard(), ISSUER);
    expect(loyaltyClass).toMatchObject({
      id: `${ISSUER}.tabletap-r-${RESTAURANT_ID}`,
      issuerName: "Café Prueba",
      programLogo: { sourceUri: { uri: `${ORIGIN}/icons/icon-512.png` } },
      reviewStatus: "UNDER_REVIEW",
    });
  });
});
