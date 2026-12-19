"use client";

import Link from "next/link";
import { Fragment, useState, type ReactNode } from "react";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateLocale } from "@/lib/format";
import { planLabel } from "@/lib/plan";
import type { RestaurantBilling } from "@/lib/admin-billing-summary";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { ExpandIcon } from "@/components/ui/icons.react-component";
import { toggledRow } from "@/lib/admin-teams";
import type { AdminRestaurantRow } from "./AdminPanel.react-component";
import BillingLine from "./AdminBillingLine.react-component";
import AdminUsageDialog from "./AdminUsageDialog.react-component";
import AdminTierDialog, { type TierAssignment } from "./AdminTierDialog.react-component";
import AdminSuspendDialog, { type SuspendReason } from "./AdminSuspendDialog.react-component";
import AdminTrialDialog from "./AdminTrialDialog.react-component";
import AdminRowMenu from "./AdminRowMenu.react-component";

interface AdminRestaurantsProps {
  restaurants: AdminRestaurantRow[];
  /** Every plan in the catalog, cheapest first. */
  plans: string[];
  busy: boolean;
  onMovePlan: (id: string, doneMsg: string, choice: TierAssignment) =>
    Promise<{ billingState?: RestaurantBilling | null } | null>;
  onDelete: (id: string) => void;
  /** A restaurant's logins, shown when its row is opened. */
  team: (restaurantId: string) => ReactNode;
  onSuspend: (id: string, reason: SuspendReason, doneMsg: string) => Promise<boolean>;
  /** suspendedAt: the suspension on screen, so a newer one is never lifted by mistake. */
  onLift: (id: string, doneMsg: string, suspendedAt: string) => Promise<boolean>;
  onTrial: (id: string, endsAt: string | null, doneMsg: string) => Promise<boolean>;
}

/**
 * Every restaurant, with its plan and the way to change it.
 *
 * Moving a restaurant moves its whole team: a plan belongs to the restaurant,
 * not to any one login. Asked first, because what the team can use changes the
 * moment it is confirmed.
 */
export default function AdminRestaurants({ restaurants, plans, busy, onMovePlan, team, onDelete, onSuspend, onLift, onTrial }: AdminRestaurantsProps) {
  const t = useT();
  const { locale } = useLocale();
  const confirm = useConfirm();
  // Show the server's confirmed billing state while the page refreshes.
  const [shown, setShown] = useState<Record<string, { before: RestaurantBilling; after: RestaurantBilling }>>({});
  function billingFor(row: AdminRestaurantRow): RestaurantBilling {
    const display = shown[row.id];
    return display?.before === row.billing ? display.after : row.billing;
  }

  // The row whose trial the admin is changing.
  const [trialRow, setTrialRow] = useState<AdminRestaurantRow | null>(null);

  async function changeTrial(endsAt: string | null): Promise<void> {
    if (!trialRow) return;
    const r = trialRow;
    setTrialRow(null);
    await onTrial(r.id, endsAt, t(endsAt ? "adminTrial.extended" : "adminTrial.ended", { name: r.name }));
  }

  // The row whose suspension the admin is changing.
  const [suspending, setSuspending] = useState<AdminRestaurantRow | null>(null);

  async function changeSuspension(reason: SuspendReason | null): Promise<void> {
    if (!suspending) return;
    const r = suspending;
    setSuspending(null);
    if (reason) await onSuspend(r.id, reason, t("adminSuspend.done", { name: r.name }));
    else if (r.billing.suspended_at) await onLift(r.id, t("adminSuspend.lifted", { name: r.name }), r.billing.suspended_at);
  }

  // Only one restaurant's team is open at a time.
  const [openId, setOpenId] = useState<string | null>(null);

  const [usage, setUsage] = useState<AdminRestaurantRow | null>(null);
  const [picking, setPicking] = useState<AdminRestaurantRow | null>(null);

  async function assign(choice: TierAssignment): Promise<void> {
    if (!picking) return;
    const done = choice.billing === "payment_link" ? "admin.tierLinkSent"
      : choice.extendUntil ? "admin.tierExtended"
        : choice.billing === "next_bill" ? "admin.tierNextBillDone"
          : choice.billing === "test" ? "admin.tierTestDone" : "admin.planMoved";
    const result = await onMovePlan(picking.id, t(done, { name: picking.name, plan: planLabel(choice.plan) }), choice);
    if (!result) return;
    const after = result.billingState;
    if (after) setShown(previous => ({ ...previous, [picking.id]: { before: picking.billing, after } }));
    setPicking(null);
  }

  async function askDelete(r: AdminRestaurantRow): Promise<void> {
    const sure = await confirm({
      title: t("admin.deleteRestaurantConfirm", { name: r.name }),
      message: t("admin.deleteRestaurantMsg"),
      confirmLabel: t("admin.deleteRestaurant"),
      danger: true,
    });
    if (sure) onDelete(r.id);
  }

  return (
    <div className="tt-section">
      <div className="tt-admin-table">
        <div className="tt-admin-tr tt-admin-tr--rest tt-staff-thead" aria-hidden="true">
          <span>{t("admin.restaurant")}</span>
          <span>{t("admin.foundingOwner")}</span>
          <span>{t("admin.plan")}</span>
          <span className="tt-admin-num">{t("admin.team")}</span>
          <span>{t("admin.created")}</span>
          <span />
        </div>
        {restaurants.map(r => (
          <Fragment key={r.id}>
          <div className="tt-admin-tr tt-admin-tr--rest">
            <span className="tt-staff-cell tt-admin-rest-name" title={r.name}>
              <button type="button" className="tt-admin-expand" aria-expanded={openId === r.id}
                aria-controls={`admin-team-${r.id}`} aria-label={t(openId === r.id ? "admin.hideTeam" : "admin.showTeam", { name: r.name })}
                onClick={() => setOpenId(open => toggledRow(open, r.id))}>
                <ExpandIcon size={14} aria-hidden="true" />
                <strong>{r.name}</strong>
              </button>
              <BillingLine billing={billingFor(r)} />
            </span>
            <span className="tt-staff-cell tt-muted" title={r.owner_email}>
              {r.owner_email}
            </span>
            <span className="tt-admin-plan"><span className="tt-plan-chip">{planLabel(billingFor(r).plan)}</span></span>
            <span className="tt-admin-num">{r.team_count}</span>
            <span className="tt-muted tt-text-12">
              {new Date(r.created_at).toLocaleDateString(dateLocale(locale), {
                day: "2-digit",
                month: "short",
              })}
            </span>
            <span className="tt-admin-row-actions">
              <button type="button" className="tt-btn tt-btn-outline tt-btn-sm"
                aria-label={t("admin.managePlanTitle", { name: r.name })} disabled={busy} onClick={() => setPicking(r)}>
                {t("admin.managePlan")}
              </button>
              <Link className="tt-btn tt-btn-outline tt-btn-sm" href={`/dashboard/admin/restaurants/${r.id}`}>{t("adminView.open")}</Link>
              <AdminRowMenu label={t("admin.moreActions", { name: r.name })} items={[
                { label: t("admin.usage"), onSelect: () => setUsage(r) },
                ...(billingFor(r).plan_status === "trialing" && !billingFor(r).stripe_subscription_id
                  ? [{ label: t("adminTrial.button"), disabled: busy, onSelect: () => setTrialRow(r) }] : []),
                { label: t(r.billing.suspended_at ? "adminSuspend.lift" : "adminSuspend.suspend"), disabled: busy, onSelect: () => setSuspending(r) },
                { label: t("admin.deleteRestaurant"), danger: true, disabled: busy, onSelect: () => void askDelete(r) },
              ]} />
            </span>
          </div>
          {openId === r.id && (
            <div id={`admin-team-${r.id}`} className="tt-admin-team" role="region" aria-label={t("admin.teamOf", { name: r.name })}>
              {team(r.id)}
            </div>
          )}
          </Fragment>
        ))}
      </div>
      {usage ? <AdminUsageDialog id={usage.id} name={usage.name} onClose={() => setUsage(null)} /> : null}
      {trialRow ? (
        <AdminTrialDialog
          name={trialRow.name}
          endsAt={billingFor(trialRow).trial_ends_at}
          busy={busy}
          onClose={() => setTrialRow(null)}
          onConfirm={endsAt => void changeTrial(endsAt)}
        />
      ) : null}
      {suspending ? (
        <AdminSuspendDialog
          name={suspending.name}
          suspended={Boolean(suspending.billing.suspended_at)}
          busy={busy}
          onClose={() => setSuspending(null)}
          onConfirm={reason => void changeSuspension(reason)}
        />
      ) : null}
      {picking ? (
        <AdminTierDialog
          name={picking.name}
          plan={billingFor(picking).plan}
          plans={plans}
          billedByStripe={Boolean(billingFor(picking).stripe_subscription_id)}
          busy={busy}
          onClose={() => setPicking(null)}
          onAssign={choice => void assign(choice)}
        />
      ) : null}
    </div>
  );
}
