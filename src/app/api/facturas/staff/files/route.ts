import type { NextRequest } from "next/server";
import { isCfdiFileKind, readCfdiFile, recordCfdiFile } from "@/lib/facturas/files";
import { facturasOutcome, withFacturasStaff } from "@/lib/facturas/staff";
import { canonicalUuid } from "@/lib/uuid";

export const runtime = "nodejs";

export async function POST(req: NextRequest): Promise<Response> {
  return withFacturasStaff(req, async staff => {
    const requestId = canonicalUuid(req.nextUrl.searchParams.get("request"));
    const kind = req.nextUrl.searchParams.get("kind");
    if (!requestId || !isCfdiFileKind(kind)) return facturasOutcome("invalid");
    const file = await readCfdiFile(req, kind);
    if (file.outcome !== "ok") return facturasOutcome(file.outcome);
    return facturasOutcome(await recordCfdiFile(staff, requestId, kind, file));
  });
}
