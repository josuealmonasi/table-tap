// ============================================================================
// Keeping wallet passes current after a card changes.
//
// SERVER-ONLY. The database marks the pass as changed in the same transaction
// as the stamp, redemption, adjustment or new code (`wallet_pass_touch_*`
// triggers: `changed_at` moves, `pushed_at` clears), whichever path made it —
// staff, the till, a payment, the SQL editor. This hook, called by the routes
// after they commit, pushes that card and any other pending pass of the same
// restaurant: an APNs push to each registered iPhone, a rewrite of the
// current Google object, and the retirement of Google objects whose code was
// replaced. A reissued code is never written to an existing copy: the
// database already dropped the old iPhones and moved the generation on.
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
import { retireGoogleObject, updateGoogleCard } from "./google-api";
import { cardLabel } from "@/lib/loyalty/credential";
import { loadWalletCard } from "./card";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH = 10;

interface PassRow {
  card_id: string;
  apple_token_hash: string | null;
  google_object: boolean;
  google_retired: number[];
  generation: number;
  credential_digest: string;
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
    .select("card_id, apple_token_hash, google_object, google_retired, generation, credential_digest, locale, changed_at")
    .eq("restaurant_id", restaurantId)
    .or(`card_id.eq.${cardId},pushed_at.is.null`)
    .limit(BATCH);
  if (error || !data?.length) return;
  const rows = data as PassRow[];
  if (apple) await pushApple(db, apple, rows.filter(r => r.apple_token_hash));
  const retired = new Set<string>();
  if (google) {
    for (const row of rows) {
      if (await retireGoogle(google, restaurantId, row)) retired.add(row.card_id);
      if (row.google_object) await updateGoogle(google, restaurantId, row);
    }
  }
  for (const row of rows) {
    // Only what was pushed: a change that landed meanwhile stays pending.
    await db.from("wallet_passes")
      .update({ pushed_at: new Date().toISOString(), ...(retired.has(row.card_id) ? { google_retired: [] } : {}) })
      .eq("card_id", row.card_id).eq("changed_at", row.changed_at);
  }
}

/** Retires every replaced generation; true when all of them were. */
async function retireGoogle(google: GoogleWalletConfig, restaurantId: string, row: PassRow): Promise<boolean> {
  if (!row.google_retired?.length) return false;
  try {
    for (const generation of row.google_retired) {
      await retireGoogleObject(google, restaurantId, row.card_id, generation, cardLabel(row.card_id));
    }
    return true;
  } catch {
    console.error("google wallet retire failed");
    return false;
  }
}

/** The current generation's object, only if the card still has that generation's code. */
async function updateGoogle(google: GoogleWalletConfig, restaurantId: string, row: PassRow): Promise<void> {
  const card = await loadWalletCard(restaurantId, row.card_id, isLocale(row.locale) ? row.locale : "es", walletOrigin());
  if (!card || card.credentialDigest !== row.credential_digest) return;
  await updateGoogleCard(google, card, row.generation).catch(() => console.error("google wallet update failed"));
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
