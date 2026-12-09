import { createHash } from "node:crypto";
import { mayManageFacturas, type FacturasStaff } from "./staff";

const BUCKET = "cfdi-files";
const fileRules = {
  pdf: { max: 5 * 1024 * 1024, type: "application/pdf" },
  xml: { max: 1024 * 1024, type: "application/xml" },
};

export type CfdiFileKind = keyof typeof fileRules;

export function isCfdiFileKind(kind: string | null): kind is CfdiFileKind {
  return kind === "pdf" || kind === "xml";
}

export async function readCfdiFile(req: Request, kind: CfdiFileKind): Promise<Buffer | null> {
  const max = fileRules[kind].max;
  if (!req.body || req.headers.get("content-type") !== "application/octet-stream"
    || Number(req.headers.get("content-length")) > max) return null;

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = Buffer.concat(chunks, bytes);
  if (kind === "pdf") return /^%PDF-\d\.\d/.test(body.subarray(0, 8).toString("ascii")) ? body : null;
  // Accept a CFDI XML document without parsing or resolving any XML entities.
  const text = body.toString("utf8");
  return /^\s*(?:<\?xml\s[^?]*\?>\s*)?<(?:[\w.-]+:)?Comprobante[\s>]/.test(text)
    && !/<!DOCTYPE|<!ENTITY/i.test(text) ? body : null;
}

const hash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export async function recordCfdiFile(
  staff: FacturasStaff, requestId: string, kind: CfdiFileKind, body: Buffer,
): Promise<string | null> {
  const { db, restaurant } = staff;
  const restaurantId = restaurant.id;
  const { data: request, error: readError } = await db.from("cfdi_requests").select("status")
    .eq("restaurant_id", restaurantId).eq("id", requestId).maybeSingle();
  if (readError) return null;
  if (!request) return "not_found";
  if (request.status !== "in_progress") return "illegal";

  const sha256 = hash(body);
  const { data: registered, error: registrationError } = await db.from("cfdi_files")
    .select("bytes, sha256, purged_at").eq("restaurant_id", restaurantId)
    .eq("request_id", requestId).eq("kind", kind).maybeSingle();
  if (registrationError) return null;
  if (registered?.purged_at) return "illegal";
  if (registered && (registered.bytes !== body.length || registered.sha256 !== sha256)) {
    return "file_conflict";
  }
  if (!await mayManageFacturas(staff)) return "forbidden";

  const storage = db.storage.from(BUCKET);
  const key = `${restaurantId}/${requestId}/${kind}`;
  const { error: writeError } = await storage.upload(key, body, { contentType: fileRules[kind].type, upsert: false });
  if (writeError) {
    // An identical retry can finish registration after a dropped response.
    // Never delete or overwrite the object: another request may have registered it.
    const { data: existing, error } = await storage.download(key);
    if (error || !existing) return null;
    if (existing.size !== body.length || hash(new Uint8Array(await existing.arrayBuffer())) !== sha256) {
      return "file_conflict";
    }
  }
  const { error } = await db.from("cfdi_files").upsert({
    request_id: requestId, restaurant_id: restaurantId, kind, object_key: key,
    bytes: body.length, sha256,
  }, { onConflict: "request_id,kind", ignoreDuplicates: true });
  return error ? null : "ok";
}
