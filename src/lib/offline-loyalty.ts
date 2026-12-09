import type { PosSaleBody } from "@/lib/pos-sale";

export function withoutOfflineLoyalty<T extends object>(body: T): Omit<T, "loyaltyCode" | "loyaltyAttachment" | "loyaltyCardId"> {
  const { loyaltyCode, loyaltyAttachment, loyaltyCardId, ...receipt } = body as T & Pick<PosSaleBody,
    "loyaltyCode" | "loyaltyAttachment" | "loyaltyCardId">;
  return receipt;
}

export function publicHeldSale<T extends { body: object }>(sale: T): T {
  return sale.body ? { ...sale, body: withoutOfflineLoyalty(sale.body) } : sale;
}
