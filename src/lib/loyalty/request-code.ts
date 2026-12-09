import { jsonBody } from "@/lib/json-body";
import { normalizeCode } from "./code";

/** The card credential is accepted from a JSON body, never a request URL. */
export async function readCardCode(req: Request): Promise<string | null> {
  const body = await jsonBody<{ code?: unknown }>(req);
  return typeof body?.code === "string" ? normalizeCode(body.code) : null;
}
