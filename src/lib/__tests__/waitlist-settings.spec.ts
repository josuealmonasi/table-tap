import { beforeEach, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, broken: false, saved: [] as Record<string, unknown>[] }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => ({
  select: () => ({ eq: () => ({ maybeSingle: async () => s.broken ? { data: null, error: { message: "offline" } } : { data: s.row, error: null } }) }),
  upsert: async (row: Record<string, unknown>) => { s.saved.push(row); return { error: null }; },
}) }) }));
vi.mock("@/lib/api-error", () => ({ apiError: async (key: string, status: number) => Response.json({ key }, { status }) }));
vi.mock("@/lib/plan-guard", () => ({ planBlocks: async () => null }));
import { readWaitlistSettings, saveWaitlistSettings, takeWaitlistFields, waitlistPhoneSeconds } from "@/lib/waitlist-server";
import { WAITLIST_PHONE_SECONDS } from "@/lib/waitlist";

beforeEach(() => { s.row = null; s.broken = false; s.saved = []; });

it("offers thirty seconds to five minutes in steps of thirty", () => {
  expect(WAITLIST_PHONE_SECONDS).toEqual(Array.from({ length: 10 }, (_, i) => (i + 1) * 30));
});
it("saves a step on the list and refuses anything else", async () => {
  const body: Record<string, unknown> = { waitlist_phone_seconds: 90, name: "Bistró" };
  expect(takeWaitlistFields(body)).toEqual({ waitlist_phone_seconds: 90 });
  expect(body).toEqual({ name: "Bistró" });
  expect(await saveWaitlistSettings("r", "ana@example.invalid", { waitlist_phone_seconds: 90 })).toBeNull();
  expect(s.saved).toMatchObject([{ restaurant_id: "r", phone_seconds: 90 }]);
  for (const bad of [0, 10, 45, 330, "60", null]) {
    expect((await saveWaitlistSettings("r", "ana@example.invalid", { waitlist_phone_seconds: bad }))?.status).toBe(400);
  }
  expect(s.saved).toHaveLength(1);
});
it("reads one minute until somebody picks, and when it cannot be read", async () => {
  expect((await readWaitlistSettings("r")).phoneSeconds).toBe(60);
  s.row = { enabled: true, qr_mode: "printed", phone_seconds: 180 };
  expect(await waitlistPhoneSeconds("r")).toBe(180);
  s.broken = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await waitlistPhoneSeconds("r")).toBe(60);
});
