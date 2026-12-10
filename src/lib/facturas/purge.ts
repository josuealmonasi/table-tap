import type { createAdminClient } from "@/lib/supabase/admin";
import { CFDI_FILE_BUCKET } from "./files";

const BATCH_SIZE = 100;

export async function purgeCfdiFiles(db: ReturnType<typeof createAdminClient>, deadline: AbortSignal) {
  const { data: purged, error: purgeError } = await db.rpc("cfdi_purge_v1");
  // Already-queued files still need deletion if this run's retention RPC fails.
  const purgeOk = !purgeError && typeof purged === "number" && Number.isSafeInteger(purged) && purged >= 0;
  let deleted = 0;
  while (!deadline.aborted) {
    const { data, error } = await db.from("cfdi_purge_queue").select("object_key")
      .is("deleted_at", null).order("queued_at").order("object_key").limit(BATCH_SIZE);
    if (error || !data) break;
    if (!data.length) return { ok: purgeOk, purged: purgeOk ? purged : null, deleted };

    const keys = data.map(row => row.object_key);
    // Missing objects are already gone. A failed request is retried on the next run.
    const removed = await db.storage.from(CFDI_FILE_BUCKET).remove(keys);
    if (removed.error) break;
    const acknowledged = await db.from("cfdi_purge_queue").update({ deleted_at: new Date().toISOString() })
      .in("object_key", keys).is("deleted_at", null).select("object_key");
    if (acknowledged.error) break;
    deleted += acknowledged.data?.length ?? 0;
  }
  return { ok: false, purged: purgeOk ? purged : null, deleted };
}
