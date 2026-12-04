/** The largest count the database integer column can hold. */
export const MAX_PRODUCT_STOCK = 2_147_483_647;

export function isProductStock(value: unknown): value is number | null {
  return value === null || (
    typeof value === "number" && Number.isInteger(value) &&
    value >= 0 && value <= MAX_PRODUCT_STOCK
  );
}
