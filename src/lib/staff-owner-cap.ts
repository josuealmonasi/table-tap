import { apiError } from "@/lib/api-error";

export const MAX_STAFF_OWNERS = 3;

export function isStaffOwnerCap(error: { code?: string; message: string } | null): boolean {
  return error?.code === "23514" && error.message === "tt_staff_owner_cap";
}

export function staffOwnerCapResponse() {
  return apiError("apiErr.ownerCap", 409, { n: MAX_STAFF_OWNERS });
}
