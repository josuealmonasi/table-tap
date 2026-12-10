import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signCfdiTicketToken, verifyCfdiTicketToken } from "@/lib/cfdi-ticket-token";

const secret = "cfdi-token-test";
const ticket = {
  restaurantId: "0abc0000-0000-4000-8000-000000000000",
  orderIds: ["fabc0000-0000-4000-8000-000000000001", "0abc0000-0000-4000-8000-000000000002"],
};

describe("CFDI ticket tokens", () => {
  beforeEach(() => vi.stubEnv("SUPABASE_SECRET_KEY", secret));
  afterEach(() => vi.unstubAllEnvs());

  it("normalizes UUIDs and preserves the first order for the printed folio", () => {
    const token = signCfdiTicketToken({
      restaurantId: ticket.restaurantId.toUpperCase(),
      orderIds: ticket.orderIds.map(id => id.toUpperCase()),
    });
    expect(verifyCfdiTicketToken(token)).toEqual(ticket);
  });

  it("supports the schema's fifty-order maximum", () => {
    const orderIds = Array.from({ length: 50 }, (_, i) => `0abc0000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(verifyCfdiTicketToken(signCfdiTicketToken({ ...ticket, orderIds }))).toEqual({ ...ticket, orderIds });
    expect(() => signCfdiTicketToken({ ...ticket, orderIds: [...orderIds, ticket.orderIds[0]] })).toThrow();
  });

  it("rejects changes to the restaurant, orders, signature, or signature domain", () => {
    const token = signCfdiTicketToken(ticket);
    const [body, signature] = token.split(".");
    const changed = [
      { ...ticket, restaurantId: ticket.orderIds[0] },
      { ...ticket, orderIds: [...ticket.orderIds].reverse() },
    ];
    for (const value of changed) {
      expect(verifyCfdiTicketToken(`${Buffer.from(JSON.stringify(value)).toString("base64url")}.${signature}`)).toBeNull();
    }
    const otherSignature = createHmac("sha256", secret).update(`receipt-version-v1|${body}`).digest("base64url");
    expect(verifyCfdiTicketToken(`${body}.${otherSignature}`)).toBeNull();
    expect(verifyCfdiTicketToken(`${token}.`)).toBeNull();
    vi.stubEnv("SUPABASE_SECRET_KEY", "rotated-key");
    expect(verifyCfdiTicketToken(token)).toBeNull();
  });

  it("rejects invalid signed payloads and unbounded input", () => {
    const body = Buffer.from(JSON.stringify({ ...ticket, orderIds: [ticket.orderIds[0], ticket.orderIds[0].toUpperCase()] })).toString("base64url");
    const signature = createHmac("sha256", secret).update(`cfdi-ticket-v1|${body}`).digest("base64url");
    expect(verifyCfdiTicketToken(`${body}.${signature}`)).toBeNull();
    expect(verifyCfdiTicketToken("a".repeat(2801))).toBeNull();
    expect(verifyCfdiTicketToken(ticket)).toBeNull();
    expect(() => signCfdiTicketToken({ ...ticket, orderIds: [] })).toThrow();
  });

  it("fails closed without a configured secret", () => {
    const token = signCfdiTicketToken(ticket);
    vi.stubEnv("SUPABASE_SECRET_KEY", undefined);
    expect(() => signCfdiTicketToken(ticket)).toThrow();
    expect(() => verifyCfdiTicketToken(token)).toThrow();
  });
});
