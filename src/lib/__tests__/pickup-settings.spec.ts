import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

/**
 * Order ahead's switch, preparation time and hours. Switching it on is what
 * makes the restaurant's link offer it, so it needs everything a pickup
 * needs at checkout: the tier, live hours and card payments.
 */

vi.mock("@/lib/api-error", () => ({
  apiError: async (key: string, status = 400) => NextResponse.json({ error: key }, { status }),
}));
const planBlocks = vi.fn(async (): Promise<NextResponse | null> => null);
vi.mock("@/lib/plan-guard", () => ({ planBlocks: () => planBlocks() }));

let saved: Record<string, unknown> | null = null;
let place = { stripe_account_id: "acct_1" as string | null, stripe_charges_enabled: true };
const upserts: { row: Record<string, unknown>; options: unknown }[] = [];
let upsertError: { code: string; message: string } | null = null;
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q = {
        select: () => q, eq: () => q,
        maybeSingle: async () => ({ data: table === "restaurants" ? place : saved, error: null }),
        upsert: async (row: Record<string, unknown>, options: unknown) => {
          upserts.push({ row, options });
          return { error: upsertError };
        },
      };
      return q;
    },
  }),
}));

const { savePickupSettings, takePickupFields } = await import("@/lib/pickup-settings");
const lunch = { enabled: true, rules: [{ days: [1, 2, 3], allDay: false, start: "12:00", end: "16:00" }] };
const answer = async (r: NextResponse | null) => r ? { status: r.status, ...(await r.json()) } : null;

beforeEach(() => {
  saved = null;
  place = { stripe_account_id: "acct_1", stripe_charges_enabled: true };
  upserts.length = 0;
  upsertError = null;
  planBlocks.mockResolvedValue(null);
});

describe("pickup settings", () => {
  it("takes the pickup fields out of a settings body and leaves the rest for the restaurant row", () => {
    const body: Record<string, unknown> = { accepting_orders: true, pickup_enabled: false, pickup_prep_minutes: 25 };
    expect(takePickupFields(body)).toEqual({ pickup_enabled: false, pickup_prep_minutes: 25 });
    expect(body).toEqual({ accepting_orders: true });
  });

  it("saves hours and switches pickup on, scoped to this restaurant", async () => {
    expect(await savePickupSettings("r1", "owner@example.com", { pickup_hours: lunch, pickup_enabled: true })).toBeNull();
    expect(upserts[0].row).toMatchObject({ restaurant_id: "r1", enabled: true, hours: lunch, updated_by: "owner@example.com" });
    expect(upserts[0].options).toEqual({ onConflict: "restaurant_id" });
  });

  it("refuses switching on without hours, without card payments, or off the tier", async () => {
    expect(await answer(await savePickupSettings("r1", null, { pickup_enabled: true })))
      .toEqual({ status: 409, error: "apiErr.pickupNeedsHours" });
    saved = { enabled: false, hours: lunch };
    place = { stripe_account_id: null, stripe_charges_enabled: false };
    expect(await answer(await savePickupSettings("r1", null, { pickup_enabled: true })))
      .toEqual({ status: 409, error: "apiErr.pickupNeedsCard" });
    planBlocks.mockResolvedValueOnce(NextResponse.json({ error: "plan.needs.pickup" }, { status: 403 }));
    expect((await savePickupSettings("r1", null, { pickup_enabled: true }))?.status).toBe(403);
    expect(upserts).toEqual([]);
  });

  it("always lets pickup be switched off, and refuses clearing the hours while it is on", async () => {
    saved = { enabled: true, hours: lunch };
    planBlocks.mockResolvedValue(NextResponse.json({ error: "plan.needs.pickup" }, { status: 403 }));
    expect(await savePickupSettings("r1", null, { pickup_enabled: false })).toBeNull();
    expect(upserts[0].row).toMatchObject({ enabled: false });
    expect(await answer(await savePickupSettings("r1", null, { pickup_hours: null })))
      .toEqual({ status: 409, error: "apiErr.pickupNeedsHours" });
  });

  it("clamps the preparation time and refuses values that are not settings", async () => {
    expect(await savePickupSettings("r1", null, { pickup_prep_minutes: 500 })).toBeNull();
    expect(upserts[0].row.prep_minutes).toBe(120);
    for (const bad of [{ pickup_prep_minutes: "" }, { pickup_enabled: "yes" }, { pickup_hours: "always" },
      { pickup_hours: { enabled: true, rules: [] } }, { pickup_hours: [] },
      { pickup_hours: { enabled: true, rules: [null] } }, { pickup_hours: { enabled: true, rules: ["mon"] } },
      { pickup_hours: { enabled: true, rules: [{ allDay: true }] } },
      { pickup_hours: { enabled: true, rules: [{ days: "1,2", allDay: true }] } },
      { pickup_hours: { enabled: true, rules: [{ days: [7], allDay: true }] } },
      { pickup_hours: { enabled: true, rules: [{ days: [1.5], allDay: true }] } },
      { pickup_hours: { enabled: true, rules: [{ days: ["1"], allDay: true }] } }]) {
      expect((await savePickupSettings("r1", null, bad))?.status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("answers the database's own rule as missing hours", async () => {
    saved = { enabled: false, hours: lunch };
    upsertError = { code: "23514", message: "restaurant_pickup_settings_hours_live" };
    expect(await answer(await savePickupSettings("r1", null, { pickup_enabled: true })))
      .toEqual({ status: 409, error: "apiErr.pickupNeedsHours" });
  });
});
