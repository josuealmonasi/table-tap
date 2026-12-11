import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { saldoRefusal } from "./refusal";

/**
 * A card delete the database refused because the card still holds saldo.
 *
 * Deleting a loyalty card is refused by trigger while its Saldo account has a
 * balance, a pending top-up or a live hold (`saldo_block_delete`, schema.sql),
 * and the delete RPC answers that as an error. Without this the routes read it
 * as a crash and answered 500. Returns a 409 with the message for who asked —
 * the restaurant (`staff`) or the card's own phone (`diner`) — or null when the
 * error is something else, which the route keeps treating as a failure.
 */
export async function saldoBlocksCardDelete(
  error: { message?: string } | null | undefined,
  audience: "staff" | "diner",
): Promise<NextResponse | null> {
  if (saldoRefusal(error) !== "card_has_balance") return null;
  return await apiError(audience === "staff" ? "apiErr.loyaltyDeleteSaldo" : "rewards.deleteSaldo", 409);
}
