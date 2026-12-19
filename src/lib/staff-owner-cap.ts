import { apiError } from "@/lib/api-error";
import { MAX_STAFF_OWNERS } from "@/lib/staff-owner-limit";

export { MAX_STAFF_OWNERS };

export function isStaffOwnerCap(error: { code?: string; message: string } | null): boolean {
  return error?.code === "23514" && error.message === "tt_staff_owner_cap";
}

export function staffOwnerCapResponse() {
  return apiError("apiErr.ownerCap", 409, { n: MAX_STAFF_OWNERS });
}
