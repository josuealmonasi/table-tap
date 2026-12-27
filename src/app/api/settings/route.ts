import { isTipPeriod } from "@/lib/tip-split";
import { FISCAL_KEYS, isFiscalField, normalizeFiscalSettings } from "@/lib/fiscal-settings";
import { FACTURA_CONTACT_MAX } from "@/lib/facturas/intake";
import { isTicketFont } from "@/lib/ticket-font-ids";
import { invalidatePublicMenu } from "@/lib/public-menu-cache";
import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { jsonBody } from "@/lib/json-body";
import { cleanRestaurantName, RESTAURANT_NAME_MAX } from "@/lib/restaurant-name";
import { isAllowedTimeZone } from "@/lib/timezones";
import { createAdminClient } from "@/lib/supabase/admin";
import { logEvent } from "@/lib/activity-log";
import { actingManager } from "@/lib/api-guard";
import { frozenBlocks, planBlocks } from "@/lib/plan-guard";
import { isOwnStorageUrl } from "@/lib/images";
import { isDinerCurrency } from "@/lib/diner-currency";
import { repriceOpenService } from "@/lib/service-reprice";
import { PICKUP_MANAGER_FIELDS, PICKUP_OWNER_FIELDS, savePickupSettings, takePickupFields } from "@/lib/pickup-settings";
import { saveWaitlistSettings, takeWaitlistFields, WAITLIST_FIELDS } from "@/lib/waitlist-server";
import { clampTicketTimes, DEFAULT_TICKET_LATE_MINUTES, DEFAULT_TICKET_WARN_MINUTES } from "@/lib/ticket-wait";

export const runtime = "nodejs";

// Fields each role may change. Identity + currency are the owner's; managers
// get the operational controls (tax + order pausing). There is no service
// charge to set any more (owner's decision, 2026-11-11; the database refuses it).
/** Fields that no longer exist but an old open form may still send. */
const DEPRECATED_FIELDS = new Set(["service_enabled", "service_pct"]);

const OWNER_FIELDS = new Set([
  ...FISCAL_KEYS,
  "ticket_font",
  "name",
  "logo",
  "tagline",
  "currency",
  "timezone",
  "tax_pct",
  "tax_show_breakdown",
  "accepting_orders",
  "cover_url",
  "cover_enabled",
  "logo_url",
  "allow_pay_later",
  "badges_enabled",
  "deals_tab_enabled",
  "split_enabled",
  "factura_requests_enabled",
  "factura_contact",
  "low_stock_alerts_enabled",
  "low_stock_threshold",
  "auto_print_kitchen",
  "print_ticket_at_till",
  "ticket_warn_minutes",
  "ticket_late_minutes",
  "tip_period",
  // What Support may decide alone: the owner's call, never a manager's.
  "support_limit",
  // Order ahead, saved in its own table (pickup-settings.ts).
  ...PICKUP_OWNER_FIELDS,
  // The waitlist, in its own table too (waitlist-server.ts).
  ...WAITLIST_FIELDS,
]);
// A manager runs the floor, so they decide whether the floor is being told
// about work waiting — the same reasoning that gives them the kill switch.
const MANAGER_FIELDS = new Set([
  "low_stock_alerts_enabled",
  "low_stock_threshold",
  "tax_pct",
  "tax_show_breakdown",
  "accepting_orders",
  "badges_enabled",
  "deals_tab_enabled",
  // How a table settles up is the floor's business, and the manager is who the
  // floor asks when a party wants it turned off for the night.
  "split_enabled",
  "factura_requests_enabled",
  "factura_contact",
  // Whoever shares the tips decides how often.
  "tip_period",
  // A manager runs the floor, and the kitchen printer is floor equipment.
  "auto_print_kitchen",
  // The till's paper is floor equipment too.
  "print_ticket_at_till",
  // And knows how long the kitchen should take on a busy night.
  "ticket_warn_minutes",
  "ticket_late_minutes",
  // Pickup on or off for the night, and how long it takes; not its hours.
  ...PICKUP_MANAGER_FIELDS,
  // The line at the door is the floor's.
  ...WAITLIST_FIELDS,
]);

// POST /api/settings — owner or manager updates restaurant settings, with the
// allowed field set enforced by role. Writes with the secret key after the
// membership check (managers can't update `restaurants` under RLS).
export async function POST(req: NextRequest) {
  const actor = await actingManager();
  if (!actor) return await apiError("apiErr.forbidden", 403);

  // Frozen with the rest of the desk work. The line `locked` draws is between
  // what an owner does at a desk — settings, staff, promotions — and what the
  // floor does mid-service: taking payment, moving orders, discounting a table
  // in front of the diners sitting at it. The second kind keeps working, and
  // so does everything the diner touches.
  const frozen = await frozenBlocks(actor.restaurantId);
  if (frozen) return frozen;

  const body = await jsonBody<Record<string, unknown>>(req);
  if (!body) return await apiError("apiErr.invalidRequest", 400);
  const allowed = actor.role === "owner" ? OWNER_FIELDS : MANAGER_FIELDS;

  const update: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    // A Settings tab opened before the service charge was removed still sends
    // it with every save. Dropped, not refused: refusing would block the
    // owner's other changes, and the database keeps the charge off anyway.
    if (DEPRECATED_FIELDS.has(key)) continue;
    if (!allowed.has(key)) {
      return await apiError("apiErr.settingNotAllowed", 403);
    }
    update[key] = value;
  }
  if (Object.keys(update).length === 0) {
    return NextResponse.json({ ok: true });
  }

  if ("name" in update) {
    const name = cleanRestaurantName(update.name);
    if (!name) return await apiError("apiErr.restaurantNameLength", 400, { n: RESTAURANT_NAME_MAX });
    update.name = name;
  }

  const fiscalError = normalizeFiscalSettings(update);
  if (fiscalError) return await apiError(fiscalError, 400);
  if ("ticket_font" in update && !isTicketFont(update.ticket_font)) return await apiError("apiErr.invalidRequest", 400);

  if ("tip_period" in update && !isTipPeriod(update.tip_period)) return await apiError("apiErr.invalidRequest", 400);

  if ("factura_requests_enabled" in update && typeof update.factura_requests_enabled !== "boolean") {
    return await apiError("apiErr.invalidRequest", 400);
  }
  if ("factura_contact" in update) {
    const contact = typeof update.factura_contact === "string" ? update.factura_contact.trim() : update.factura_contact;
    if (contact !== null && (typeof contact !== "string" || [...contact].length > FACTURA_CONTACT_MAX || contact.includes("\0"))) {
      return await apiError("apiErr.invalidRequest", 400);
    }
    update.factura_contact = contact || null;
  }

  // Letting the food out before it is paid for comes with the plan. Checked
  // when switching it on and not off: someone downgrading has to be able to
  // put it back as it was.
  if (update.allow_pay_later === true) {
    const blocked = await planBlocks(actor.restaurantId, "deferredPayment");
    if (blocked) return blocked;
  }

  if ("currency" in update && !isDinerCurrency(update.currency)) {
    return await apiError("apiErr.badCurrency", 400);
  }

  // Only a zone the selector actually offers. An arbitrary string would make
  // Intl throw on every customer page load, and there's no reason to store one.
  if ("timezone" in update && !isAllowedTimeZone(String(update.timezone))) {
    return await apiError("apiErr.badTimezone");
  }

  // The cover must live in our own storage, not wherever the client says. An
  // arbitrary URL would be rendered to every diner who scans the QR code, and
  // would leak their IP to whoever is hosting it. Clearing it is allowed.
  for (const field of ["cover_url", "logo_url"] as const) {
    if (field in update && update[field] && !isOwnStorageUrl(String(update[field]))) {
      return await apiError("apiErr.badCover", 400);
    }
  }

  // Clamp the numeric ranges the DB constraints also enforce.
  if ("service_pct" in update) {
    update.service_pct = Math.min(30, Math.max(0, Number(update.service_pct) || 0));
  }
  if ("tax_pct" in update) {
    update.tax_pct = Math.min(100, Math.max(0, Number(update.tax_pct) || 0));
  }
  // The column allows 0 to 1,000,000; a value outside comes back clamped, and
  // a non-number is refused rather than saved as 0 (which would stop Support).
  if ("support_limit" in update) {
    const limit = Number(update.support_limit);
    if (update.support_limit === null || update.support_limit === "" || !Number.isFinite(limit)) return await apiError("apiErr.invalidRequest", 400);
    update.support_limit = Math.round(Math.min(1_000_000, Math.max(0, limit)) * 100) / 100;
  }
  // Same range the column's constraint allows, so a fat-fingered number comes
  // back as a clamped setting rather than a 500 from Postgres.
  // Saved as a pair, so "late" always stays after "warn".
  // A value left out keeps what is saved: posting only "warn" must never
  // reset a saved "late" to the default (Codex's review of #560).
  if ("ticket_warn_minutes" in update || "ticket_late_minutes" in update) {
    let saved: { ticket_warn_minutes?: number; ticket_late_minutes?: number } = {};
    if (!("ticket_warn_minutes" in update) || !("ticket_late_minutes" in update)) {
      const { data, error } = await createAdminClient().from("restaurants")
        .select("ticket_warn_minutes, ticket_late_minutes").eq("id", actor.restaurantId).maybeSingle();
      if (error) return await apiError("apiErr.generic", 503);
      saved = data ?? {};
    }
    const times = clampTicketTimes(
      update.ticket_warn_minutes ?? saved.ticket_warn_minutes ?? DEFAULT_TICKET_WARN_MINUTES,
      update.ticket_late_minutes ?? saved.ticket_late_minutes ?? DEFAULT_TICKET_LATE_MINUTES,
    );
    update.ticket_warn_minutes = times.warn;
    update.ticket_late_minutes = times.late;
  }
  if ("low_stock_threshold" in update) {
    update.low_stock_threshold = Math.min(
      999,
      Math.max(0, Math.floor(Number(update.low_stock_threshold) || 0)),
    );
  }

  // Order ahead lives in its own table, saved first: a refusal there (no
  // hours, no card payments, not on the tier) changes nothing else.
  const pickup = takePickupFields(update);
  if (Object.keys(pickup).length > 0) {
    const refused = await savePickupSettings(actor.restaurantId, actor.email, pickup);
    if (refused) return refused;
  }
  const waitlist = takeWaitlistFields(update);
  if (Object.keys(waitlist).length > 0) {
    const refused = await saveWaitlistSettings(actor.restaurantId, actor.email, waitlist);
    if (refused) return refused;
  }

  // A saved RFC that already had a free trial elsewhere ends this one
  // (`one_trial_per_rfc`); the owner is told rather than finding Carta later.
  const trialBefore = "rfc" in update ? await planStatus(actor.restaurantId) : null;
  const { error } = Object.keys(update).length > 0
    ? await createAdminClient().from("restaurants").update(update).eq("id", actor.restaurantId)
    : { error: null };
  invalidatePublicMenu(actor.restaurantId);
  if (error) {
    // Card fees this month were counted in the old currency; the ceiling has
    // no currency, so the switch waits for the 1st (owner's decision).
    if (error.message === "currency locked until next month") return await apiError("apiErr.currencyLockedMonth", 409);
    console.error("settings save failed:", error.message);
    return await apiError("apiErr.nameSave", 500);
  }

  // Named fields only: a log line reading "settings updated" answers nothing,
  // and the values themselves are what an owner comes back to check.
  // Private fiscal values stay out of the activity feed shared with staff.
  await logEvent({
    restaurantId: actor.restaurantId,
    actor: actor.email,
    entity: "settings",
    action:
      "accepting_orders" in update
        ? update.accepting_orders
          ? "resumed"
          : "paused"
        : "updated",
    detail: Object.entries({ ...update, ...pickup, ...waitlist })
      .map(([k, v]) => isFiscalField(k) ? k
        : `${k}: ${(typeof v === "string" && v.length > 30) || (typeof v === "object" && v !== null) ? "…" : v}`)
      .join(", "),
  });

  // Switching the service charge off, or lowering it, takes it off the bills
  // nobody has started paying — the owner said there is no service charge, and
  // a MX$4.00 salad kept being owed as MX$4.40. It never adds to them.
  if ("service_enabled" in update || "service_pct" in update) {
    const { data: now, error: readError } = await createAdminClient()
      .from("restaurants")
      .select("service_enabled, service_pct")
      .eq("id", actor.restaurantId)
      .single();
    const pct = now ? (now.service_enabled ? Number(now.service_pct) || 0 : 0) : null;
    const repriced = readError || pct === null ? null : await repriceOpenService(actor.restaurantId, pct);
    // Saved, but the open bills still carry the old charge: said so, because
    // "saved" would have the owner believe the bills changed too. Saving again
    // runs it again.
    if (repriced === null) return await apiError("apiErr.serviceRepriceFailed", 500);
    return NextResponse.json({ ok: true, repriced });
  }
  if (trialBefore === "trialing" && (await planStatus(actor.restaurantId)) !== "trialing") {
    return NextResponse.json({ ok: true, trialEnded: true });
  }
  return NextResponse.json({ ok: true });
}

async function planStatus(restaurantId: string): Promise<string | null> {
  const { data } = await createAdminClient().from("restaurants").select("plan_status").eq("id", restaurantId).maybeSingle();
  return (data?.plan_status as string | undefined) ?? null;
}
