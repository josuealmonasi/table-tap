import type { Role } from "@/lib/membership";

/** Roles the till-load route accepts, and only while new Saldo is available. */
export const canLoadSaldoAtTill = (role: Role, available: boolean): boolean =>
  available && (role === "owner" || role === "manager" || role === "cashier");
