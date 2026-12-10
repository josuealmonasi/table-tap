// ============================================================================
// Keeping wallet passes current after a card changes.
//
// SERVER-ONLY. The database marks the pass as changed in the same transaction
// as the stamp, redemption, adjustment or new code (`wallet_pass_touch_*`
// triggers: `changed_at` moves, `pushed_at` clears), whichever path made it —
// staff, the till, a payment, the SQL editor. This hook, called by the routes
// after they commit, pushes that card and any other pending pass of the same
// restaurant: an APNs push to each registered iPhone, a PATCH of the Google
// object.
//
// With no wallet configured it returns before touching anything: no query, no
// network, no error. It never throws and runs after the response, so a wallet
// that is down never fails, slows or repeats a stamp.
// ============================================================================
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isLocale } from "@/lib/i18n";
import { appleWalletConfig, googleWalletConfig, walletOrigin, type AppleWalletConfig, type GoogleWalletConfig } from "./config";
import { signerFromP12 } from "./signing";
import { pushPassUpdates } from "./apns";
import { updateGoogleCard } from "./google-api";
import { loadWalletCard } from "./card";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH = 10;

interface PassRow {
  card_id: string;
  apple_token_hash: string | null;
  google_object: boolean;
  locale: string;
  changed_at: string;
}

export function walletCardChanged(restaurantId: string, cardId: string): void {
  const apple = appleWalletConfig();
  const google = googleWalletConfig();
  if ((!apple && !google) || !UUID.test(restaurantId) || !UUID.test(cardId)) return;
  const task = () => syncWalletPasses(restaurantId, cardId, apple, google)
    .catch(() => console.error("wallet update failed"));
  try {
    after(task);
  } catch {
    // Outside a request (a script, a test): run it now, still detached.
    void task();
  }
}

export async function syncWalletPasses(
  restaurantId: string, cardId: string, apple: AppleWalletConfig | null, google: GoogleWalletConfig | null,
): Promise<void> {
  const db = createAdminClient();
  const { data, error } = await db.from("wallet_passes")
    .select("card_id, apple_token_hash, google_object, locale, changed_at")
    .eq("restaurant_id", restaurantId)
    .or(`card_id.eq.${cardId},pushed_at.is.null`)
    .limit(BATCH);
  if (error || !data?.length) return;
  const rows = data as PassRow[];
  if (apple) await pushApple(db, apple, rows.filter(r => r.apple_token_hash));
  if (google) {
    for (const row of rows.filter(r => r.google_object)) {
      const card = await loadWalletCard(restaurantId, row.card_id, isLocale(row.locale) ? row.locale : "es", walletOrigin());
      if (card) await updateGoogleCard(google, card).catch(() => console.error("google wallet update failed"));
    }
  }
  for (const row of rows) {
    // Only what was pushed: a change that landed meanwhile stays pending.
    await db.from("wallet_passes").update({ pushed_at: new Date().toISOString() })
      .eq("card_id", row.card_id).eq("changed_at", row.changed_at);
  }
}

async function pushApple(db: ReturnType<typeof createAdminClient>, apple: AppleWalletConfig, rows: PassRow[]) {
  if (!rows.length) return;
  const { data, error } = await db.from("wallet_registrations").select("push_token")
    .in("card_id", rows.map(r => r.card_id));
  if (error || !data?.length) return;
  const tokens = [...new Set(data.map(r => r.push_token as string))];
  const signer = signerFromP12(apple.p12, apple.p12Password, apple.wwdrPem);
  const outcome = await pushPassUpdates(signer, apple.passTypeId, tokens);
  if (outcome.gone.length) await db.from("wallet_registrations").delete().in("push_token", outcome.gone);
  if (outcome.failed) console.error(`apple wallet push failed for ${outcome.failed} device(s)`);
}
