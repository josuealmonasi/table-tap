import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-error";
import { actingManager } from "@/lib/api-guard";
import { tokenHash } from "@/lib/digest-recipients";
import { isValidEmail, normalizeEmail } from "@/lib/email";
import { requestLocale } from "@/lib/i18n";
import { jsonBody } from "@/lib/json-body";
import { sendMail } from "@/lib/mail";
import { can, dashboardFrozen } from "@/lib/plan";
import { invalidatePublicMenu } from "@/lib/public-menu-cache";
import { getPlan } from "@/lib/plan-server";
import { isRateLimited } from "@/lib/rate-limit";
import { siteOrigin } from "@/lib/site-origin";
import { stockConfirmationMail } from "@/lib/stock-email/mail";
import {
  addStockRecipient, listStockRecipients, MAX_STOCK_EMAIL_RECIPIENTS, removeStockRecipient,
} from "@/lib/stock-email/recipients";
import { parseStockEmail, withDefaults } from "@/lib/stock-email/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { canonicalUuid } from "@/lib/uuid";

export const runtime = "nodejs";

async function authorize(write = false) {
  const actor = await actingManager();
  if (!actor) return apiError("apiErr.forbidden", 403);
  const plan = await getPlan(actor.restaurantId);
  if (!plan || (!can(plan.limits, "inventory") && !can(plan.limits, "costs"))) {
    return apiError("apiErr.stockEmailPlan", 409);
  }
  if (write && dashboardFrozen(plan.status)) return apiError("plan.frozen", 402);
  return actor;
}

async function readRestaurant(db: ReturnType<typeof createAdminClient>, id: string) {
  const { data, error } = await db.from("restaurants").select("name, owner_id, stock_email").eq("id", id).single();
  if (error) throw new Error("could not read inventory email settings", { cause: error });
  const settings = parseStockEmail(data.stock_email);
  if (!settings) throw new Error("invalid saved inventory email settings");
  return { name: data.name as string, ownerId: data.owner_id as string | null, settings };
}

export async function GET(): Promise<NextResponse> {
  try {
    const actor = await authorize();
    if (actor instanceof NextResponse) return actor;
    const db = createAdminClient();
    const [restaurant, recipients] = await Promise.all([
      readRestaurant(db, actor.restaurantId), listStockRecipients(db, actor.restaurantId),
    ]);
    return NextResponse.json({ settings: withDefaults(restaurant.settings), recipients, max: MAX_STOCK_EMAIL_RECIPIENTS });
  } catch {
    return apiError("apiErr.generic", 503);
  }
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  try {
    const actor = await authorize(true);
    if (actor instanceof NextResponse) return actor;
    const settings = parseStockEmail(await jsonBody(req));
    if (!settings) return apiError("apiErr.stockEmailSettings", 400);
    const db = createAdminClient();
    const restaurant = await readRestaurant(db, actor.restaurantId);
    // A manual stop stays in force when the schedule is edited.
    if (settings.enabled && !restaurant.settings.enabled && !(await listStockRecipients(db, actor.restaurantId)).length) {
      const owner = restaurant.ownerId ? await db.auth.admin.getUserById(restaurant.ownerId) : null;
      const email = owner?.data.user?.email;
      if (owner?.error || !email) return apiError("apiErr.stockEmailOwner", 409);
      const { outcome } = await addStockRecipient(db, actor.restaurantId, normalizeEmail(email), actor.email);
      if (!["confirmed", "exists", "full"].includes(outcome)) return apiError("apiErr.stockEmailOwner", 409);
    }
    const { data, error } = await db.from("restaurants").update({ stock_email: settings })
      .eq("id", actor.restaurantId).select("id").maybeSingle();
    if (error || !data) throw new Error("could not save inventory email settings", { cause: error });
    invalidatePublicMenu(actor.restaurantId);
    return NextResponse.json({ settings: withDefaults(settings), recipients: await listStockRecipients(db, actor.restaurantId) });
  } catch {
    return apiError("apiErr.generic", 503);
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const actor = await authorize(true);
    if (actor instanceof NextResponse) return actor;
    const body = await jsonBody<{ email?: unknown }>(req);
    const email = typeof body?.email === "string" ? normalizeEmail(body.email) : "";
    if (!isValidEmail(email)) return apiError("apiErr.stockEmailAddress", 400);
    if (await isRateLimited(`stock-email-recipient:${actor.restaurantId}`, 10, 3600)) return apiError("apiErr.tooManyWait", 429);

    const db = createAdminClient();
    const restaurant = await readRestaurant(db, actor.restaurantId);
    const { outcome, token } = await addStockRecipient(db, actor.restaurantId, email, actor.email);
    if (outcome === "exists") return apiError("apiErr.stockEmailExists", 409);
    if (outcome === "full") return apiError("apiErr.stockEmailFull", 409, { max: MAX_STOCK_EMAIL_RECIPIENTS });
    if (outcome !== "confirmed" && outcome !== "added") return apiError("apiErr.notFound", 404);
    if (outcome === "added") {
      const link = `${siteOrigin(req)}/stock-email/confirm?t=${token}`;
      const sent = await sendMail({ to: email, ...stockConfirmationMail(restaurant.name, link, requestLocale(req)),
        signal: AbortSignal.timeout(5000) });
      if (!sent.sent) {
        const { error } = await db.from("stock_email_recipients").delete().eq("restaurant_id", actor.restaurantId)
          .eq("status", "pending").eq("confirm_token_hash", tokenHash(token));
        if (error) throw new Error("could not roll back the unsent confirmation", { cause: error });
        return apiError("apiErr.stockEmailConfirmation", 503);
      }
    }
    return NextResponse.json({ recipients: await listStockRecipients(db, actor.restaurantId) });
  } catch {
    return apiError("apiErr.generic", 503);
  }
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  try {
    const actor = await authorize(true);
    if (actor instanceof NextResponse) return actor;
    const body = await jsonBody<{ id?: unknown }>(req);
    const id = canonicalUuid(body?.id);
    if (!id) return apiError("apiErr.invalidRequest", 400);
    const db = createAdminClient();
    if (!await removeStockRecipient(db, actor.restaurantId, id)) return apiError("apiErr.notFound", 404);
    return NextResponse.json({ recipients: await listStockRecipients(db, actor.restaurantId) });
  } catch {
    return apiError("apiErr.generic", 503);
  }
}
