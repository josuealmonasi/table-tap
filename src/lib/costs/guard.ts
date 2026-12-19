import type { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { frozenBlocks, planBlocks } from "@/lib/plan-guard";

/**
 * What stops a manager changing the restaurant's costs: a frozen dashboard,
 * or a tier without them. Said once for every costs route; who is calling is
 * checked in each route itself, where the guard can be seen.
 */
export async function costsBlocks(restaurantId: string): Promise<NextResponse | null> {
  return (await frozenBlocks(restaurantId)) ?? (await planBlocks(restaurantId, "costs"));
}

/** A uuid, or null. */
export function uuidOf(raw: unknown): string | null {
  return typeof raw === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw) ? raw : null;
}

/** The plan may change after the route's first read, before the writer locks it. */
export async function costsWriteError(code: string, restaurantId: string): Promise<NextResponse | null> {
  if (code === "PT402") return await apiError("plan.frozen", 402);
  if (code === "PT403") return await planBlocks(restaurantId, "costs") ?? await apiError("plan.needs.costs", 403, { plan: "Casa" });
  if (code === "PT404") return await apiError("apiErr.notFound", 404);
  return null;
}
