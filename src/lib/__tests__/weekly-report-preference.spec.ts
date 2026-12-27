import { beforeEach, expect, it, vi } from "vitest";
import { saveWeeklyReport } from "@/app/dashboard/profile/digest-actions";

const { rpc, getMember } = vi.hoisted(() => ({ rpc: vi.fn(), getMember: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/membership", async () => ({ getMember, MANAGES: (role: string) => role === "owner" || role === "manager" }));

const signedInAs = (role: string | null) => getMember.mockResolvedValue({
  user: { id: "user-1" }, membership: role && { role, restaurant: { id: "restaurant-1" } } });
beforeEach(() => { rpc.mockReset().mockResolvedValue({ data: true, error: null }); });

it.each(["owner", "manager"])("lets %s choose for the restaurant they are signed in to", async role => {
  signedInAs(role);
  expect(await saveWeeklyReport(true)).toBe(true);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("set_weekly_report_v1", { p_restaurant: "restaurant-1", p_user: "user-1", p_enabled: true });
});

it.each(["waiter", "cashier", "kitchen", "support", null])("does not let %s", async role => {
  signedInAs(role);
  expect(await saveWeeklyReport(true)).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
});

it("saves nothing that is not a yes or a no", async () => {
  signedInAs("owner");
  expect(await saveWeeklyReport("yes" as never)).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
});
