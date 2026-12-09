import { createHash, randomUUID } from "node:crypto";
import { hasPdfStructure, readStampUuid } from "./document-validation";
import type { FacturasStaff } from "./staff";

export const CFDI_FILE_BUCKET = "cfdi-files";
const fileRules = {
  pdf: { max: 5 * 1024 * 1024, type: "application/pdf" },
  xml: { max: 1024 * 1024, type: "application/xml" },
};

export type CfdiFileKind = keyof typeof fileRules;
type CfdiFileRead =
  | { outcome: "ok"; body: Buffer; stampUuid: string | null }
  | { outcome: "invalid" | "invalid_file" | "file_too_large" };

export function isCfdiFileKind(kind: string | null): kind is CfdiFileKind {
  return kind === "pdf" || kind === "xml";
}

export async function readCfdiFile(req: Request, kind: CfdiFileKind): Promise<CfdiFileRead> {
  const max = fileRules[kind].max;
  if (Number(req.headers.get("content-length")) > max) return { outcome: "file_too_large" };
  if (!req.body || req.headers.get("content-type") !== "application/octet-stream") return { outcome: "invalid" };

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > max) {
        await reader.cancel().catch(() => undefined);
        return { outcome: "file_too_large" };
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = Buffer.concat(chunks, bytes);
  const stampUuid = kind === "xml" ? readStampUuid(body) : null;
  return (kind === "pdf" ? hasPdfStructure(body) : stampUuid !== null)
    ? { outcome: "ok", body, stampUuid }
    : { outcome: "invalid_file" };
}

export async function recordCfdiFile(
  { db, restaurant, userId }: FacturasStaff, requestId: string, kind: CfdiFileKind,
  file: Extract<CfdiFileRead, { outcome: "ok" }>,
): Promise<unknown> {
  const uploadId = randomUUID();
  const key = `${restaurant.id}/${requestId}/${kind}/${uploadId}`;
  const args = {
    p_request: requestId, p_restaurant: restaurant.id, p_actor_user: userId, p_kind: kind,
    p_upload: uploadId, p_bytes: file.body.length, p_sha256: createHash("sha256").update(file.body).digest("hex"),
    p_stamp_uuid: file.stampUuid,
  };
  // Reserve cleanup before touching Storage. Each attempt uses a fresh key,
  // so deleting an abandoned attempt cannot race the next upload.
  const { data: reservation, error: reserveError } = await db.rpc("cfdi_record_file_v1", { ...args, p_stored: false });
  if (reserveError) return null;
  if (reservation === "stored") return "ok";
  if (reservation !== "ok") return reservation;

  const { error: writeError } = await db.storage.from(CFDI_FILE_BUCKET)
    .upload(key, file.body, { contentType: fileRules[kind].type, upsert: false });
  if (writeError) return null;

  const { data, error } = await db.rpc("cfdi_record_file_v1", { ...args, p_stored: true });
  return error ? null : data;
}
