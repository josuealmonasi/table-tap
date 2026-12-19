import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { purgeCfdiFiles } from "@/lib/facturas/purge";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  if (!cronAuthorized(request)) return NextResponse.json({ ok: false }, { status: 401, headers });

  try {
    const deadline = AbortSignal.timeout(50_000);
    const db = createAdminClient((input, init) => fetch(input, {
      ...init, signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
    }));
    const result = await purgeCfdiFiles(db, deadline);
    if (result.ok) return NextResponse.json(result, { headers });
    console.error("Scheduled invoice purge did not finish", result);
    return NextResponse.json(result, { status: 503, headers });
  } catch {
    console.error("Scheduled invoice purge failed");
    return NextResponse.json({ ok: false }, { status: 503, headers });
  }
}
