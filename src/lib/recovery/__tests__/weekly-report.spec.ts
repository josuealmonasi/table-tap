import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mailConfigured, sendMail, type Mail } from "@/lib/mail";
import { readWeeklyStopToken } from "@/lib/weekly-report-token";
import type { RecoveryContext } from "../job";
import { readWeeklyFigures, type WeeklyFigures } from "../weekly-figures";
import { recoverWeeklyReports } from "../weekly-report";

vi.mock("@/lib/mail", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/mail")>(),
  sendMail: vi.fn(), mailConfigured: vi.fn() }));
vi.mock("../weekly-figures", async importOriginal => ({ ...await importOriginal<typeof import("../weekly-figures")>(),
  readWeeklyFigures: vi.fn() }));

const restaurantId = "33333333-3333-4333-8333-333333333333";
const owner = "11111111-1111-4111-8111-111111111111";
const manager = "22222222-2222-4222-8222-222222222222";
const figures: WeeklyFigures = { from: new Date("2026-12-14T06:00:00Z"), lastDay: new Date("2026-12-20T06:00:00Z"),
  sales: 1000, change: null, orders: 10, regulars: null, deposits: null, margins: null, buy: null };
const person = (id: string, user: string, isOwner: boolean, locale: string | null) => ({ id, restaurant_id: restaurantId, user_id: user,
  week_start: "2026-12-14", created_at: "2026-12-21T14:00:00Z", email: `${id}@example.test`, is_owner: isOwner, locale });

let rows: ReturnType<typeof person>[];
let claims: Record<string, number | null>;
let finished: Record<string, unknown>[];
let calls: string[];

function context(): RecoveryContext {
  const db = {
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      calls.push(name);
      if (name === "claim_weekly_report_v1") return { data: claims[args.p_report as string], error: null };
      if (name === "finish_weekly_report_v1") {
        finished.push(args);
        rows = rows.filter(r => r.id !== args.p_report);
        return { data: true, error: null };
      }
      return { data: 0, error: null };
    },
    from: (table: string) => {
      const q = { select: () => q, order: () => q, eq: () => q, range: () => q,
        returns: async () => ({ data: rows, count: rows.length, error: null }),
        single: async () => ({ data: { id: restaurantId, name: "Bistro", currency: "MXN", timezone: "America/Mexico_City", plan_limits: null }, error: null }) };
      calls.push(table);
      return q;
    },
  };
  return { db, client: {}, deadline: Date.now() + 10_000 } as unknown as RecoveryContext;
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "weekly-fixture-secret");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://test.example");
  vi.spyOn(console, "error").mockImplementation(() => {});
  rows = [person("a", owner, true, "es"), person("b", manager, false, "en")];
  claims = { a: 1, b: 1 };
  finished = [];
  calls = [];
  vi.mocked(mailConfigured).mockReturnValue(true);
  vi.mocked(sendMail).mockReset().mockResolvedValue({ sent: true });
  vi.mocked(readWeeklyFigures).mockReset().mockResolvedValue(figures);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it("sends each person their own copy, in their language, and reads the week once", async () => {
  const result = await recoverWeeklyReports(context());
  expect(result).toMatchObject({ done: 2, failed: 0, pending: 0 });
  expect(readWeeklyFigures).toHaveBeenCalledOnce();
  const [first, second] = vi.mocked(sendMail).mock.calls.map(([mail]) => mail as Mail);
  expect(first).toMatchObject({ to: "a@example.test", subject: "Tu semana con TableTap · Bistro", idempotencyKey: "weekly-report/a/1" });
  expect(second).toMatchObject({ to: "b@example.test", subject: "Your week with TableTap · Bistro" });
  const token = /\/weekly-report\/stop\?t=(\S+)$/.exec(first.text)![1];
  expect(readWeeklyStopToken(token)).toEqual({ restaurantId, userId: owner, locale: "es" });
  expect(first.headers).toMatchObject({ "List-Unsubscribe": `<https://test.example/api/weekly-report/stop?t=${token}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  expect(finished.map(f => f.p_outcome)).toEqual(["sent", "sent"]);
});

it("sends nothing for a report another run already took", async () => {
  claims.a = null;
  await recoverWeeklyReports(context());
  expect(vi.mocked(sendMail).mock.calls.map(([mail]) => (mail as Mail).to)).toEqual(["b@example.test"]);
});

it.each([
  ["a lost answer is not tried again", () => vi.mocked(sendMail).mockRejectedValue(new Error("reset")), "uncertain"],
  ["a refusal that may pass is", () => vi.mocked(sendMail).mockResolvedValue({ sent: false, reason: "failed", retryable: true, status: 429 }), "retry"],
  ["a refusal that never will is not", () => vi.mocked(sendMail).mockResolvedValue({ sent: false, reason: "failed", retryable: false, status: 422 }), "failed"],
])("%s", async (_name, arrange, outcome) => {
  arrange();
  const result = await recoverWeeklyReports(context());
  expect(finished.map(f => f.p_outcome)).toEqual([outcome, outcome]);
  expect(result).toMatchObject({ done: 0, failed: 2 });
});

it("writes nobody down without a mail provider, so no week is spent", async () => {
  vi.mocked(mailConfigured).mockReturnValue(false);
  expect(await recoverWeeklyReports(context())).toMatchObject({ done: 0, failed: 0, pending: 0 });
  expect(calls).toEqual([]);
});
