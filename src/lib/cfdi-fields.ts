import { receiptCents } from "@/lib/receipt-amount";

// Match PostgreSQL's character limits and reject characters it cannot store.
export function validCfdiText(value: string, max: number): boolean {
  return value.length > 0 && value.length <= 2 * max
    && !/[\0\p{Surrogate}]/u.test(value) && Array.from(value).length <= max;
}

export function validCfdiDate(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 10
    || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export const CFDI_RFC = /^[A-Z\u00d1&]{3,4}[0-9]{6}[A-Z0-9]{3}$/;
export const CFDI_POSTAL_CODE = /^[0-9]{5}$/;

export function validCfdiEmail(value: string): boolean {
  return !value || (validCfdiText(value, 254) && /^[^@\s]+@[^@\s]+$/.test(value));
}

export function validCfdiAmount(amount: unknown): amount is number {
  return typeof amount === "number" && amount > 0 && amount <= 10_000_000
    && receiptCents(amount) / 100 === amount;
}
