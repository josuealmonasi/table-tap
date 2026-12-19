import { NextRequest, NextResponse } from "next/server";
import { auditedAdminAction, type AdminAuditContext } from "@/lib/admin-audit";
import { apiError } from "@/lib/api-error";
import { getPlatformAdmin } from "@/lib/admin";
import { adminForbidden } from "@/lib/admin-refusal";
import { isUuid } from "@/lib/saldo/load-request";
import { resolveDispute, retryCharge } from "@/lib/saldo/stuck-cases";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

// PATCH /api/admin/restaurants/saldo-cases
//   { id, caseId, action: "taken" | "returned", evidence, note } settles a chargeback no rule can
//   { id, caseId, action: "retry" } reads a charge again
async function settle(_req: NextRequest, { body, ...audit }: AdminAuditContext) {
  const admin = await getPlatformAdmin();
  if (!admin) return await adminForbidden();
  const { id, caseId, action, evidence, note } = body ?? {};
  if (!isUuid(id) || !isUuid(caseId)) return await apiError("apiErr.invalidRequest", 400);
  const db = createAdminClient();
  if (action === "retry") {
    const retried = await retryCharge(db, id, caseId);
    if (!retried.ok) return await apiError("apiErr.generic", 500);
    return retried.data ? NextResponse.json({ ok: true }) : await apiError("apiErr.saldoCaseGone", 409);
  }
  if (action !== "taken" && action !== "returned") return await apiError("apiErr.invalidRequest", 400);
  if (typeof evidence !== "string" || typeof note !== "string") return await apiError("apiErr.invalidRequest", 400);
  const settled = await resolveDispute(db, id, caseId, action, evidence, note, admin.userId);
  if (settled.ok) return NextResponse.json({ ok: true });
  if (settled.refusal === "note") return await apiError("apiErr.saldoCaseNote", 400);
  if (settled.refusal === "evidence_moved") return await apiError("apiErr.saldoCaseMoved", 409);
  if (settled.refusal === "clawback" || settled.refusal === "not_in_review") return await apiError("apiErr.saldoCaseGone", 409);
  console.error("saldo case not settled", caseId, audit.targetId, settled.refusal ?? settled.error);
  return await apiError("apiErr.generic", 500);
}

export const PATCH = auditedAdminAction("restaurant.saldo_case", settle);
