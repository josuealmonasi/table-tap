import type { createAdminClient } from "@/lib/supabase/admin";
import { saldoRefusal } from "./refusal";
import type { SaldoResult } from "./types";

/** The server's own client: every Saldo primitive is service_role only. */
export type SaldoDb = ReturnType<typeof createAdminClient>;

/**
 * Call one Saldo primitive and sort its answer: data, a named refusal, or an
 * error that is neither. A missing answer is an error, never an empty success.
 */
export async function callSaldo<T>(db: SaldoDb, fn: string, args: Record<string, unknown>): Promise<SaldoResult<T>> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const refusal = saldoRefusal(error);
    return refusal ? { ok: false, refusal } : { ok: false, refusal: null, error: error.message };
  }
  if (data === null || data === undefined) return { ok: false, refusal: null, error: `${fn} answered nothing` };
  return { ok: true, data: data as T };
}
