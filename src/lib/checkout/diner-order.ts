import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { dinerOrderRefusal, type DinerOrderRefusal } from "./diner-order-refusal";

export { dinerOrderRefusal, type DinerOrderRefusal };

/** The diner's answer for each refusal, in their language. */
export async function refuseDinerOrder(refusal: DinerOrderRefusal): Promise<NextResponse> {
  switch (refusal) {
    case "sittingClosed": return await apiError("apiErr.tableBillClosedScan", 409);
    case "notMember": return await apiError("apiErr.tableJoin", 403);
    case "payLaterNeedsStaff": return await apiError("apiErr.payLaterNeedsStaff", 409);
    case "sittingPayLaterFull": return await apiError("apiErr.tablePayLaterFull", 409);
  }
}
