import { everyRow } from "@/lib/paged";
import type { RestaurantBilling } from "@/lib/admin-billing-summary";
import { everyLogin } from "@/lib/logins";
import { redirect } from "next/navigation";
import { adminMfaRequired, getPlatformAdmin, pendingPlatformAdmin, platformAdminMfa } from "@/lib/admin";
import AdminMfaNudge from "@/components/dashboard/admin/AdminMfaNudge.react-component";
import { createAdminClient } from "@/lib/supabase/admin";
import { allPlans } from "@/lib/plan-server";
import { readPlatformHealth } from "@/lib/admin-health";
import { readStuckCases } from "@/lib/saldo/stuck-cases";
import { adminPlanPrices } from "@/lib/admin-prices";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import AdminPanel, {
  type AdminRestaurantRow,
  type AdminUserRow,
} from "@/components/dashboard/admin/AdminPanel.react-component";

export const dynamic = "force-dynamic";

// /dashboard/admin — the platform view: every restaurant and every login.
// Guarded by platform_admins (server-only table); everyone else bounces.
export default async function AdminPage() {
  const admin = await getPlatformAdmin();
  if (!admin) redirect((await pendingPlatformAdmin()) ? "/dashboard/admin/mfa" : "/dashboard");
  const mfaOn = (await platformAdminMfa()) === "verified";

  const db = createAdminClient();
  // Every row of each, paged: these grow with the platform, and a read that
  // stopped at the server's thousand rows showed owners as nobody and teams
  // as empty. A failed read throws, like every dashboard page — a failed read
  // here showed no restaurants and no logins on the one page that manages
  // logins — and the error screen offers a retry instead.
  const [restaurants, staff, admins, profiles, logins] = await Promise.all([
    everyRow<{ id: string; name: string; logo: string | null; owner_id: string | null; created_at: string } & RestaurantBilling>(
      (a, b) => db.from("restaurants")
        .select("id, name, logo, owner_id, created_at, plan, plan_status, stripe_subscription_id, subscribed_price, subscribed_interval, trial_ends_at, plan_ends_at, plan_period_ends_at, suspended_at, suspended_reason, closing_at")
        .order("created_at").order("id").range(a, b),
      "the restaurants",
    ),
    everyRow<{ user_id: string; restaurant_id: string; role: string }>(
      (a, b) => db.from("staff").select("user_id, restaurant_id, role").order("id").range(a, b),
      "the teams",
    ),
    everyRow<{ user_id: string }>(
      (a, b) => db.from("platform_admins").select("user_id").order("user_id").range(a, b),
      "the platform admins",
    ),
    everyRow<{ user_id: string; full_name: string | null }>(
      (a, b) => db.from("profiles").select("user_id, full_name").order("user_id").range(a, b),
      "the names",
    ),
    everyLogin(db),
  ]);

  const restaurantById = new Map(restaurants.map(r => [r.id, r]));
  const staffByUser = new Map(staff.map(s => [s.user_id, s]));
  const adminIds = new Set(admins.map(a => a.user_id));
  const nameByUser = new Map(profiles.map(p => [p.user_id, p.full_name]));
  const foundingByUser = new Map(restaurants.map(r => [r.owner_id, r]));
  const emailByUser = new Map(logins.map(u => [u.id, u.email ?? "—"]));

  const userRows: AdminUserRow[] = logins
    .map(u => {
      const membership = staffByUser.get(u.id);
      const founded = foundingByUser.get(u.id);
      const role = adminIds.has(u.id)
        ? "admin"
        : founded
          ? "owner"
          : ((membership?.role as AdminUserRow["role"] | undefined) ?? "none");
      const restaurant =
        founded ??
        (membership ? restaurantById.get(membership.restaurant_id) : undefined);
      return {
        user_id: u.id,
        email: u.email ?? "—",
        full_name: nameByUser.get(u.id) || undefined,
        role,
        founding: !!founded,
        restaurant_name: restaurant?.name,
        restaurant_id: restaurant?.id,
        plan: restaurant?.plan as string | undefined,
      };
    })
    .sort((a, b) => a.email.localeCompare(b.email));

  // The logins the row lists when opened, founding owner included: counting
  // staff rows alone left out an owner with none and disagreed with the list.
  const staffCounts = new Map<string, number>();
  for (const u of userRows) {
    if (u.restaurant_id) staffCounts.set(u.restaurant_id, (staffCounts.get(u.restaurant_id) ?? 0) + 1);
  }
  const restaurantRows: AdminRestaurantRow[] = restaurants.map(r => ({
    id: r.id,
    name: `${r.logo ?? "🍱"} ${r.name}`,
    owner_email: r.owner_id ? (emailByUser.get(r.owner_id) ?? "—") : "—",
    team_count: staffCounts.get(r.id) ?? 0,
    plan: r.plan as string,
    billed_by_stripe: Boolean(r.stripe_subscription_id),
    billing: {
      plan: r.plan, plan_status: r.plan_status, stripe_subscription_id: r.stripe_subscription_id,
      subscribed_price: r.subscribed_price === null ? null : Number(r.subscribed_price),
      subscribed_interval: r.subscribed_interval,
      trial_ends_at: r.trial_ends_at, plan_ends_at: r.plan_ends_at, plan_period_ends_at: r.plan_period_ends_at,
      suspended_at: r.suspended_at, suspended_reason: r.suspended_reason, closing_at: r.closing_at,
    },
    created_at: r.created_at,
  }));

  const restaurantOptions = restaurants.map(r => ({ id: r.id, name: r.name }));

  return (
    <ConfirmProvider>
      {!mfaOn && <AdminMfaNudge required={adminMfaRequired()} />}
      <AdminPanel
        adminUserId={admin.userId}
        restaurants={restaurantRows}
        users={userRows}
        restaurantOptions={restaurantOptions}
        plans={(await allPlans()).map(p => p.plan)}
        // One failed count must not take the console down with it.
        health={await readPlatformHealth().catch(err => { console.error("admin health", err); return null; })}
        saldoCases={await readStuckCases(createAdminClient()).catch(err => { console.error("admin saldo cases", err); return null; })}
        prices={await adminPlanPrices()}
      />
    </ConfirmProvider>
  );
}
