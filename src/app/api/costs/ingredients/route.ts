import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { logEvent } from "@/lib/activity-log";
import { logDetail } from "@/lib/log-detail";
import { actingManager } from "@/lib/api-guard";
import { costsBlocks, costsWriteError, uuidOf } from "@/lib/costs/guard";
import { readIngredientUnitLocked } from "@/lib/costs/ingredient-unit-lock";
import { planBlocks } from "@/lib/plan-guard";
import { ingredientName, ingredientUnit, leadDays, MAX_INGREDIENTS, packPrice, packSize, quantityRefusal, supplierName, type IngredientUnit } from "@/lib/costs/input";

export const runtime = "nodejs";

// /api/costs/ingredients — the restaurant's ingredients, for the owner and the
// managers on a tier with costs.
//
// POST   { name, unit, packSize, packUnit, packPrice, supplier?, leadDays? }   add one
// PATCH  { id, name, unit?, packSize, packUnit, packPrice, supplier?, leadDays? }
// DELETE { id }                                                      archive it

interface IngredientBody {
  id?: unknown; name?: unknown; unit?: unknown; packSize?: unknown; packUnit?: unknown; packPrice?: unknown; supplier?: unknown;
  leadDays?: unknown; originalPackSize?: unknown; originalPackPrice?: unknown;
}

interface Fields {
  name: string;
  pack_size?: number;
  pack_price?: number;
  supplier: string | null;
  lead_days?: number;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const blocked = await planBlocks(actor.restaurantId, "costs");
  if (blocked) return blocked;
  const id = uuidOf(req.nextUrl.searchParams.get("id"));
  if (!id) return await apiError("apiErr.invalidRequest", 400);
  const { unitLocked, error } = await readIngredientUnitLocked(actor.restaurantId, id);
  if (error) return await apiError("apiErr.generic", 500);
  if (unitLocked === null) return await apiError("apiErr.notFound", 404);
  return NextResponse.json({ unitLocked });
}

async function fieldsOf(body: IngredientBody, unit: IngredientUnit, current?: { pack_size: number; pack_price: number }): Promise<Fields | NextResponse> {
  const name = ingredientName(body.name);
  if (!name) return await apiError("apiErr.ingredientName", 400);
  const size = body.packSize === undefined && current ? undefined : packSize(body.packSize, body.packUnit, unit);
  if (size === null) return await apiError(quantityRefusal(body.packSize, "apiErr.packSize"), 400);
  // Old forms also send back the six-place price a purchase may have saved.
  const price = body.packPrice === undefined && current ? undefined
    : current && String(body.packPrice) === String(current.pack_price) ? current.pack_price : packPrice(body.packPrice);
  if (price === null) return await apiError("apiErr.packPrice", 400);
  const pack = {
    ...(size !== undefined && size !== current?.pack_size ? { pack_size: size } : {}),
    ...(price !== undefined && price !== current?.pack_price ? { pack_price: price } : {}),
  };
  const supplier = supplierName(body.supplier);
  if (supplier === "bad") return await apiError("apiErr.supplierName", 400);
  // Absent keeps what it was (2 days for a new one).
  if (body.leadDays === undefined) return { name, ...pack, supplier };
  const lead = leadDays(body.leadDays);
  if (lead === null) return await apiError("apiErr.leadDays", 400);
  return { name, ...pack, supplier, lead_days: lead };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const blocked = await costsBlocks(actor.restaurantId);
  if (blocked) return blocked;
  const body = await jsonBody<IngredientBody>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const unit = ingredientUnit(body.unit);
  if (!unit) return await apiError("apiErr.ingredientUnit", 400);
  const fields = await fieldsOf(body, unit);
  if (fields instanceof NextResponse) return fields;

  const db = createAdminClient();
  const { count } = await db.from("ingredients").select("id", { count: "exact", head: true })
    .eq("restaurant_id", actor.restaurantId).is("archived_at", null);
  if ((count ?? 0) >= MAX_INGREDIENTS) return await apiError("apiErr.tooManyIngredients", 409, { n: MAX_INGREDIENTS });

  const { data, error } = await db.from("ingredients")
    .insert({ restaurant_id: actor.restaurantId, unit, ...fields, updated_by: actor.email })
    .select("id").single();
  if (error?.code === "23505") return await apiError("apiErr.ingredientExists", 409);
  if (error || !data) return await apiError("apiErr.generic", 500);
  await logEvent({
    restaurantId: actor.restaurantId, actor: actor.email, entity: "costs", action: "created",
    detail: logDetail({ note: fields.name }),
  });
  return NextResponse.json({ ok: true, id: data.id });
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const blocked = await costsBlocks(actor.restaurantId);
  if (blocked) return blocked;
  const body = await jsonBody<IngredientBody>(req);
  const id = uuidOf(body?.id);
  if (!body || !id) return await apiError("apiErr.invalidRequest", 400);

  const db = createAdminClient();
  const { data: current } = await db.from("ingredients").select("name, unit, pack_size, pack_price, supplier, lead_days")
    .eq("id", id).eq("restaurant_id", actor.restaurantId).is("archived_at", null).maybeSingle();
  if (!current) return await apiError("apiErr.notFound", 404);
  const unit = body.unit === undefined ? current.unit as IngredientUnit : ingredientUnit(body.unit);
  if (!unit) return await apiError("apiErr.ingredientUnit", 400);
  const unitChanged = unit !== current.unit;
  const pack = { pack_size: Number(current.pack_size), pack_price: Number(current.pack_price) };
  if (unitChanged && body.packSize === undefined) return await apiError("apiErr.packSize", 400);
  if (unitChanged && body.packPrice === undefined) return await apiError("apiErr.packPrice", 400);
  const fields = await fieldsOf(body, unit, pack);
  if (fields instanceof NextResponse) return fields;

  // Compare against the values at form open. Legacy clients without a baseline
  // still get protection from changes between the route's read and update.
  const checks = new Map<"pack_size" | "pack_price", number>();
  for (const [column, submitted, original] of [
    ["pack_size", body.packSize, body.originalPackSize],
    ["pack_price", body.packPrice, body.originalPackPrice],
  ] as const) {
    if (submitted === undefined) continue;
    if (original !== undefined && (typeof original !== "number" || !Number.isFinite(original))) {
      return await apiError("apiErr.invalidRequest", 400);
    }
    // If an explicit unit change already committed, the same pack values can
    // be submitted again while retrying an edit to the other fields.
    if (body.unit !== undefined && !unitChanged && fields[column] === undefined) continue;
    checks.set(column, original ?? pack[column]);
  }

  const { pack_size, pack_price, ...details } = fields;
  if (unitChanged) {
    if ([...checks].some(([column, original]) => original !== pack[column])) {
      return await apiError("apiErr.ingredientPackChanged", 409);
    }
    const { error } = await (await createClient()).rpc("change_ingredient_unit_v1", {
      p_restaurant: actor.restaurantId, p_ingredient: id, p_unit: unit,
      p_pack_size: pack_size ?? pack.pack_size, p_pack_price: pack_price ?? pack.pack_price,
    });
    if (error?.code === "PT409" && error.message === "ingredient_unit_locked") {
      return await apiError("apiErr.ingredientUnitLocked", 409);
    }
    if (error?.code === "42501") return await apiError("apiErr.forbidden", 403);
    if (error) return await costsWriteError(error.code, actor.restaurantId) ?? await apiError("apiErr.generic", 500);
  }

  const detailsChanged = details.name !== current.name || details.supplier !== current.supplier
    || (details.lead_days !== undefined && details.lead_days !== current.lead_days);
  if (!unitChanged || detailsChanged) {
    const update = db.from("ingredients").update({ ...(unitChanged ? details : fields), updated_by: actor.email })
      .eq("id", id).eq("restaurant_id", actor.restaurantId).eq("unit", unit).is("archived_at", null);
    if (!unitChanged) for (const [column, original] of checks) update.eq(column, original);
    const { data, error } = await update.select("id");
    if (error?.code === "23505") return await apiError("apiErr.ingredientExists", 409);
    if (error) return await apiError("apiErr.generic", 500);
    if (!data?.length) {
      const { data: existing } = await db.from("ingredients").select("id")
        .eq("id", id).eq("restaurant_id", actor.restaurantId).is("archived_at", null).maybeSingle();
      return existing ? await apiError("apiErr.ingredientPackChanged", 409) : await apiError("apiErr.notFound", 404);
    }
  }
  await logEvent({
    restaurantId: actor.restaurantId, actor: actor.email, entity: "costs", action: "updated",
    detail: logDetail({ note: fields.name }),
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);
  const blocked = await costsBlocks(actor.restaurantId);
  if (blocked) return blocked;
  const id = uuidOf((await jsonBody<{ id?: unknown }>(req))?.id);
  if (!id) return await apiError("apiErr.invalidRequest", 400);

  const db = createAdminClient();
  const { data: row } = await db.from("ingredients").select("name")
    .eq("id", id).eq("restaurant_id", actor.restaurantId).maybeSingle();
  const { data: lines, error } = await db.rpc("archive_ingredient", {
    p_restaurant: actor.restaurantId, p_ingredient: id, p_actor: actor.email,
  });
  if (error) return await apiError("apiErr.generic", 500);
  if (lines === -1) return await apiError("apiErr.notFound", 404);
  await logEvent({
    restaurantId: actor.restaurantId, actor: actor.email, entity: "costs", action: "deleted",
    detail: logDetail({ note: row?.name ?? "" }),
  });
  return NextResponse.json({ ok: true, recipeLinesRemoved: lines });
}
