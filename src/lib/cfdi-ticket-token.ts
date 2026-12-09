import { createHmac, timingSafeEqual } from "node:crypto";
import { canonicalUuid } from "@/lib/uuid";

export interface CfdiTicket {
  restaurantId: string;
  orderIds: string[];
}

const MAX_ORDERS = 50; // cfdi_submit_v1
const MAX_TOKEN_LENGTH = 2800;

function normalizeTicket(restaurant: unknown, orders: unknown): CfdiTicket | null {
  const restaurantId = canonicalUuid(restaurant);
  if (!restaurantId || !Array.isArray(orders) || orders.length < 1 || orders.length > MAX_ORDERS) return null;
  const orderIds: string[] = [];
  for (const order of orders) {
    const id = canonicalUuid(order);
    if (!id) return null;
    orderIds.push(id);
  }
  if (new Set(orderIds).size !== orderIds.length) return null;
  return { restaurantId, orderIds };
}

function sign(body: string): string {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) throw new Error("Missing CFDI ticket signing key");
  return createHmac("sha256", secret).update(`cfdi-ticket-v1|${body}`).digest("base64url");
}

/** Server only. Call with the trusted receipt's orders, in printed folio order. */
export function signCfdiTicketToken(ticket: CfdiTicket): string {
  const normalized = normalizeTicket(ticket.restaurantId, ticket.orderIds);
  if (!normalized) throw new Error("Invalid CFDI ticket");
  const body = Buffer.from(JSON.stringify(normalized)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyCfdiTicketToken(token: unknown): CfdiTicket | null {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return null;
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match || match[0] !== token) return null;
  const [, body, signature] = match;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(sign(body)))) return null;

  try {
    const ticket = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return normalizeTicket(ticket?.restaurantId, ticket?.orderIds);
  } catch {
    return null;
  }
}
