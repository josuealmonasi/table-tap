import type { NextRequest } from "next/server";
import { cfdiError, cfdiJson } from "@/lib/cfdi-response";
import { isFacturasOnlyRole } from "@/lib/facturas-access";
import { getMember, MANAGES, type Membership } from "@/lib/membership";
import { clientKey, isRateLimited } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

export interface FacturasStaff {
  db: ReturnType<typeof createAdminClient>;
  restaurant: Membership["restaurant"];
  userId: string;
}

export async function mayManageFacturas({ db, restaurant, userId }: FacturasStaff): Promise<boolean> {
  const { data, error } = await db.rpc("cfdi_may_manage_v1", {
    p_restaurant: restaurant.id, p_user: userId,
  });
  if (error) throw new Error("Could not verify invoice access");
  return data === true;
}

export async function actingFacturasStaff(): Promise<FacturasStaff | null> {
  const { user, membership } = await getMember();
  if (!user || !membership || (!MANAGES(membership.role) && !isFacturasOnlyRole(membership.role))) return null;
  const staff = { db: createAdminClient(), restaurant: membership.restaurant, userId: user.id };
  return await mayManageFacturas(staff) ? staff : null;
}

const refusals = {
  forbidden: ["forbidden", 403],
  not_found: ["notFound", 404],
  invalid: ["invalid", 400],
  illegal: ["illegal", 409],
  files_missing: ["filesMissing", 409],
  uuid_taken: ["uuidTaken", 409],
  unmatched: ["unmatched", 409],
  sale_changed: ["saleChanged", 409],
  closed: ["closed", 409],
  not_settled: ["notSettled", 409],
  claimed: ["claimed", 409],
  file_conflict: ["fileConflict", 409],
  file_too_large: ["fileTooLarge", 413],
  invalid_file: ["invalidFile", 400],
  stamp_mismatch: ["stampMismatch", 409],
} as const;

export function facturasOutcome(outcome: unknown): Response | Promise<Response> {
  if (outcome === "ok") return cfdiJson({ ok: true });
  if (typeof outcome === "string" && Object.hasOwn(refusals, outcome)) {
    const [key, status] = refusals[outcome as keyof typeof refusals];
    return cfdiError(`facturasStaff.errors.${key}`, status);
  }
  return cfdiError("apiErr.generic", 503);
}

export async function withFacturasStaff(
  req: NextRequest,
  action: (staff: FacturasStaff) => Promise<Response>,
): Promise<Response> {
  try {
    const staff = await actingFacturasStaff();
    if (!staff) {
      if (await isRateLimited(`cfdi-staff-denied:${clientKey(req)}`, 180, 60, "refuse")) {
        return cfdiError("apiErr.tooManyRequests", 429);
      }
      return facturasOutcome("forbidden");
    }
    if (await facturasStaffLimited(staff, "api")) {
      return cfdiError("apiErr.tooManyRequests", 429);
    }
    return await action(staff);
  } catch {
    return cfdiError("apiErr.generic", 503);
  }
}

export function facturasStaffLimited({ restaurant, userId }: FacturasStaff, scope: "api" | "detail"): Promise<boolean> {
  return isRateLimited(`cfdi-staff-${scope}:${restaurant.id}:${userId}`, 45, 60, "refuse");
}
