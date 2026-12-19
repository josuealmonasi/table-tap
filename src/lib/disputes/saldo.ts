import { everyRow } from "@/lib/paged";
import type { DisputeDb, SaldoClawbacks } from "./types";

export interface SaldoClawback {
  source: "dispute" | "refund";
  status: "open" | "review" | "applied" | "released";
  amount_cents: number;
  frozen_cents: number;
  debited_cents: number;
  shortfall_cents: number;
}

/** What Stripe took, or may still take, from online saldo top-ups, as it stands
 * now. Null when there is nothing, so a restaurant without any sees no line. */
export function saldoClawbacks(rows: SaldoClawback[]): SaldoClawbacks | null {
  const live = rows.filter(row => row.status !== "released");
  if (live.length === 0) return null;
  const pesos = (of: SaldoClawback[], field: "amount_cents" | "frozen_cents" | "debited_cents" | "shortfall_cents") =>
    of.reduce((cents, row) => cents + Number(row[field]), 0) / 100;
  const waiting = live.filter(row => row.status === "open" || row.status === "review");
  return {
    disputed: pesos(waiting, "amount_cents"),
    frozen: pesos(waiting, "frozen_cents"),
    refunded: pesos(live.filter(row => row.source === "refund"), "amount_cents"),
    debited: pesos(live, "debited_cents"),
    openShortfall: pesos(waiting, "shortfall_cents"),
    shortfall: pesos(live.filter(row => row.status === "applied"), "shortfall_cents"),
    review: live.filter(row => row.status === "review").length,
  };
}

/** Call only after an existing manager gate, like every dispute read. */
export async function readSaldoClawbacks(db: DisputeDb, restaurant: string): Promise<SaldoClawbacks | null> {
  const live = /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY ?? "");
  return saldoClawbacks(await everyRow<SaldoClawback>((a, b) => db.from("saldo_clawbacks")
    .select("source, status, amount_cents, frozen_cents, debited_cents, shortfall_cents")
    .eq("restaurant_id", restaurant).eq("livemode", live).order("id").range(a, b), "saldo clawbacks"));
}
