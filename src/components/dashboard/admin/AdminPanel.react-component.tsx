"use client";

import { useState } from "react";
import { useAdminActions } from "@/hooks/useAdminActions";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { useT } from "@/lib/i18n/context";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import AdminCreateUser from "./AdminCreateUser.react-component";
import AdminEditUser from "./AdminEditUser.react-component";
import AdminRestaurants from "./AdminRestaurants.react-component";
import AdminHealth from "./AdminHealth.react-component";
import AdminSaldoCases from "./AdminSaldoCases.react-component";
import type { SaldoStuckCase } from "@/lib/saldo/stuck-cases";
import type { PlatformHealth } from "@/lib/admin-health-rules";
import AdminPrices from "./AdminPrices.react-component";
import type { AdminPlanPrice } from "@/lib/admin-prices";
import AdminUsersTable from "./AdminUsersTable.react-component";
import AdminTabs, { type AdminTab } from "./AdminTabs.react-component";
import { teamsByRestaurant, usersWithoutRestaurant } from "@/lib/admin-teams";
import type { RestaurantBilling } from "@/lib/admin-billing-summary";
import type { Role } from "@/lib/membership";

export interface AdminRestaurantRow {
  id: string;
  name: string;
  owner_email: string;
  team_count: number;
  created_at: string;
  /** The restaurant's plan, which every login there works under. */
  plan: string;
  billed_by_stripe: boolean;
  /** How it pays, as the Stripe sync last wrote it. */
  billing: RestaurantBilling;
}

export interface AdminUserRow {
  user_id: string;
  email: string;
  full_name?: string;
  role: "admin" | Role | "none";
  /** Founding owners' role is fixed (it comes from restaurants.owner_id). */
  founding?: boolean;
  restaurant_name?: string;
  /** Their restaurant, for actions on it (transfer ownership). */
  restaurant_id?: string;
  /** Their restaurant's plan: a login moves when its restaurant does. */
  plan?: string;
}

interface AdminPanelProps {
  adminUserId: string;
  restaurants: AdminRestaurantRow[];
  users: AdminUserRow[];
  restaurantOptions: { id: string; name: string }[];
  /** Every plan in the catalog, cheapest first. */
  plans: string[];
  /** Silent failures across the platform, counted. */
  health: PlatformHealth | null;
  /** Saldo cases only a person can settle; null when they could not be read. */
  saldoCases: SaldoStuckCase[] | null;
  /** Paid plans' prices and scheduled changes. */
  prices: AdminPlanPrice[];
}

/** The platform admin's home: every restaurant and login, with full control. */
export default function AdminPanel({
  adminUserId,
  restaurants,
  users,
  restaurantOptions,
  plans,
  health,
  saldoCases,
  prices,
}: AdminPanelProps) {
  const t = useT();
  const { busy, deleteUser, deleteRestaurant, movePlan, schedulePrice, suspend, liftSuspension, changeTrial } = useAdminActions();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<AdminUserRow | null>(null);
  const [tab, setTab] = useState<AdminTab>("restaurants");
  const teams = teamsByRestaurant(users);
  const unaffiliated = usersWithoutRestaurant(users, new Set(restaurants.map(r => r.id)));

  async function askDelete(u: AdminUserRow): Promise<void> {
    const sure = await confirm({
      title: t("admin.deleteLoginConfirm", { email: u.email }),
      message: t("admin.deleteLoginMsg"),
      confirmLabel: t("admin.deleteLogin"),
      danger: true,
    });
    if (sure) deleteUser(u.user_id);
  }
  // The same actions wherever a login is listed.
  const userActions = { adminUserId, busy, onEdit: setEditing, onDelete: (u: AdminUserRow) => void askDelete(u) };

  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head tt-admin-head">
          <Breadcrumb trail={[{ labelKey: "admin.title" }]} />
          <span className="tt-muted">{t("admin.summary", { restaurants: restaurants.length, logins: users.length })}</span>
        </header>

        <AdminHealth health={health} />
        <AdminSaldoCases cases={saldoCases} />

        <AdminTabs
          tabs={[
            { id: "restaurants", label: t("admin.tabRestaurants"), count: restaurants.length },
            { id: "logins", label: t("admin.tabLogins"), count: unaffiliated.length },
            { id: "prices", label: t("admin.tabPrices") },
          ]}
          active={tab}
          onChange={setTab}
        />

        <div role="tabpanel" tabIndex={0} id="admin-panel-restaurants" aria-labelledby="admin-tab-restaurants" hidden={tab !== "restaurants"}>
        <AdminRestaurants
          restaurants={restaurants}
          plans={plans}
          busy={busy}
          onMovePlan={movePlan}
          onDelete={deleteRestaurant}
          onSuspend={suspend}
          onLift={liftSuspension}
          onTrial={changeTrial}
          team={id => <AdminUsersTable users={teams.get(id) ?? []} showRestaurant={false} {...userActions} />}
        />

        </div>

        <div role="tabpanel" tabIndex={0} id="admin-panel-prices" aria-labelledby="admin-tab-prices" hidden={tab !== "prices"}>
        <AdminPrices prices={prices} busy={busy} onSchedule={schedulePrice} />
        </div>

        <div role="tabpanel" tabIndex={0} id="admin-panel-logins" aria-labelledby="admin-tab-logins" hidden={tab !== "logins"}>
        <div className="tt-section">
          <div className="tt-section-head">
            <h3 className="tt-serif tt-m-0">
              {t("admin.usersWithoutRestaurant")}
            </h3>
            <span className="tt-muted tt-text-12">
              {t("admin.total", { n: unaffiliated.length })}
            </span>
          </div>
          <AdminUsersTable users={unaffiliated} showRestaurant {...userActions} />
        </div>

        <AdminCreateUser restaurantOptions={restaurantOptions} />
        </div>

        {editing && (
          <AdminEditUser
            key={editing.user_id}
            user={editing}
            onClose={() => setEditing(null)}
          />
        )}
      </div>
    </div>
  );
}
