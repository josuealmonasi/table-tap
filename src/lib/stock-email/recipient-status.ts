const CONFIRM_WINDOW_MS = 7 * 86_400_000;

export interface StockEmailRecipient {
  id: string;
  email: string;
  status: "confirmed" | "pending" | "stopped";
  created_at: string;
  confirm_sent_at: string;
}

export function confirmationCutoff(now: number): string {
  return new Date(now - CONFIRM_WINDOW_MS).toISOString();
}
