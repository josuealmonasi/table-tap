import { createAdminClient } from "@/lib/supabase/admin";
import { closeSessionIfClear } from "@/lib/table-session";
/** The caller has authenticated an expired page or proven no page was opened. */
export async function retirePayNowAttempt(attemptId: string | null, orderId: string, sessionId: string | null): Promise<void> {
  const { data: sitting, error } = await createAdminClient().rpc("abandon_pay_now_order_v1", {
    p_attempt: attemptId, p_order: orderId, p_session: sessionId,
  });
  if (error) throw new Error(`Could not retire single-order checkout: ${error.message}`);
  if (sitting) await closeSessionIfClear(sitting, "paid");
}
