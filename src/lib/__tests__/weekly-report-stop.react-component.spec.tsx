import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { POST } from "@/app/api/weekly-report/stop/route";
import StopWeeklyReportPage from "@/app/weekly-report/stop/page";
import { digestStopToken } from "@/lib/digest-stop-token";
import { readWeeklyStopToken, weeklyStopToken } from "@/lib/weekly-report-token";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/rate-limit", () => ({ clientKey: () => "fixture", isRateLimited: async () => false, isRoomLimited: async () => false }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "es" }));

const userId = "11111111-1111-4111-8111-111111111111";
const restaurantId = "33333333-3333-4333-8333-333333333333";
const token = () => weeklyStopToken({ restaurantId, userId, locale: "en" });
const post = (t: string, body: string) => POST(new NextRequest(`https://test.example/api/weekly-report/stop?t=${t}`, {
  method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } }));

beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "weekly-fixture-secret");
  rpc.mockReset().mockResolvedValue({ data: true, error: null });
});
afterEach(() => vi.unstubAllEnvs());

it("only shows a button when the link is opened, in the person's language", async () => {
  const html = renderToStaticMarkup(await StopWeeklyReportPage({ searchParams: Promise.resolve({ t: token() }) }));
  expect(html).toContain("Stop receiving this weekly summary");
  expect(html).toContain(`/api/weekly-report/stop?t=${token()}`);
  expect(rpc).not.toHaveBeenCalled();
});

it("turns off that person's report and nobody else's", async () => {
  const answer = await post(token(), "stopWeekly=1");
  expect(answer.status).toBe(303);
  expect(answer.headers.get("location")).toBe("https://test.example/weekly-report/stop?stopped=1&lang=en");
  expect(rpc).toHaveBeenCalledExactlyOnceWith("set_weekly_report_v1", { p_restaurant: restaurantId, p_user: userId, p_enabled: false });
  expect(await (await post(token(), "List-Unsubscribe=One-Click")).json()).toEqual({ ok: true });
});

it("refuses a link that was changed, one from the daily digest, and a body that asks for nothing", async () => {
  const swapped = token().replace(userId, "22222222-2222-4222-8222-222222222222");
  const daily = digestStopToken({ restaurantId, userId, addressKey: "b".repeat(64), version: "0", locale: "en" });
  for (const t of [swapped, daily, "", "nope", `${token()}.x`]) {
    expect(readWeeklyStopToken(t)).toBeNull();
    expect((await post(t, "stopWeekly=1")).status).toBe(400);
  }
  expect((await post(token(), "")).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});
