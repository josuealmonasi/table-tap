"use client";

import { useState } from "react";
import { useStaff, type StaffRole } from "@/hooks/useStaff";
import RemoveStaffDialog from "@/components/dashboard/staff/RemoveStaffDialog";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast";
import Breadcrumb from "@/components/layout/Breadcrumb";
import {
  DeleteIcon,
  InviteIcon,
  RoleKitchenIcon,
  RoleManagerIcon,
  RoleOwnerIcon,
  RoleWaiterIcon,
  RoleCashierIcon,
  RoleSupportIcon,
  BillIcon,
} from "@/components/ui/icons";
import { StaffTableSkeleton } from "@/components/ui/DashSkeletons";
import { useRowMemory } from "@/hooks/useRowMemory";
import AddInDialog from "@/components/ui/AddInDialog";
import { MAX_STAFF_OWNERS } from "@/lib/staff-owner-limit";
import { isFacturasOnlyRole } from "@/lib/facturas-access";
import { hasRoom } from "@/lib/plan";

interface StaffPanelProps {
  restaurantId: string;
  /** Extra sections rendered below the team card (e.g. the activity log). */
  children?: React.ReactNode;
  /** The roles this tier can hand out (`assignableRoles`). */
  roles?: StaffRole[];
  /** Support seats on this tier (`max_support`); counted apart from the team's. */
  supportSeats?: number;
}

/** Every role, in the order the screen lists them. */
const ALL_ROLES: StaffRole[] = ["kitchen", "waiter", "cashier", "support", "manager", "owner"];
/** The invite form's longer label for each role. */
const ROLE_LABEL: Record<StaffRole, string> = {
  contador: "dash.contador",
  kitchen: "dash.roleKitchen",
  waiter: "dash.roleWaiter",
  cashier: "dash.roleCashier",
  support: "dash.roleSupport",
  manager: "dash.roleManager",
  owner: "dash.roleOwner",
};

const ROLE_ICON = {
  owner: RoleOwnerIcon,
  manager: RoleManagerIcon,
  waiter: RoleWaiterIcon,
  cashier: RoleCashierIcon,
  kitchen: RoleKitchenIcon,
  support: RoleSupportIcon,
  contador: BillIcon,
} satisfies Record<StaffRole, typeof RoleOwnerIcon>;

/** Owner-only team management: create, re-role and remove logins. */
export default function StaffPanel({ restaurantId, children, roles = [...ALL_ROLES], supportSeats = 0 }: StaffPanelProps) {
  const t = useT();
  const toast = useToast();
  const { members, loading, error, refresh, busy, addMember, updateRole, removeMember } =
    useStaff(restaurantId);
  const staffRows = useRowMemory("staff", 3, loading || error ? undefined : members.length);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole | null>(null);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  // The founding owner is not a staff row but holds one of the owner places,
  // as the staff_owner_cap trigger counts it. At the cap, Owner is offered to
  // nobody new; an existing owner keeps it shown on their own row.
  const ownersFull = members.filter(m => m.role === "owner").length + 1 >= MAX_STAFF_OWNERS;
  const supportUsed = members.filter(m => m.role === "support").length;
  const offered = (r: StaffRole): boolean => {
    if (r === "owner") return !ownersFull;
    if (r === "support") return !loading && !error && hasRoom(supportUsed, supportSeats);
    return true;
  };
  const inviteRoles = roles.filter(offered);
  const inviteRole = role === null ? inviteRoles[0] ?? "" : inviteRoles.includes(role) ? role : "";

  /** Returns whether the invite landed, so a failure keeps the dialog open. */
  async function handleAdd(e: React.FormEvent): Promise<boolean> {
    e.preventDefault();
    if (!inviteRole || !(await addMember(email.trim(), inviteRole))) return false;
    setEmail("");
    setRole(null);
    toast(t("done.inviteSent"));
    return true;
  }

  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb
            trail={[
              { labelKey: "nav.dashboard", href: "/dashboard" },
              { labelKey: "nav.staff" },
            ]}
          />
        </header>

        {/* Team logins and the activity log sit side by side on desktop. */}
        <div className="tt-cols">
          <div className="tt-section">
            <div className="tt-section-head">
              <h3 className="tt-serif" style={{ margin: 0 }}>
                {t("dash.teamLogins")}
              </h3>
              <span className="tt-muted" style={{ fontSize: 12 }}>
                {t("dash.teamHint")}
              </span>
            </div>
            {/* Support has seats of its own; saying how many are taken answers
                "can I add another" before the invite is refused. */}
            {!loading && !error && supportSeats > 0 && (
              <p className="tt-muted" style={{ fontSize: 12, margin: "0 0 var(--tt-space-2)" }} data-support-seats>
                {t("dash.supportSeats", { used: supportUsed, max: supportSeats })}
              </p>
            )}

            {error && (
              <div role="alert">
                <p>{t("done.networkError")}</p>
                <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={refresh}>
                  {t("settle.retry")}
                </button>
              </div>
            )}
            {loading && <StaffTableSkeleton rows={staffRows} />}
            {!loading && !error && members.length === 0 && (
              <p className="tt-muted" style={{ fontSize: 13 }}>
                {t("dash.noStaff")}
              </p>
            )}
            {members.length > 0 && (
              <div className="tt-staff-table">
                <div className="tt-staff-tr tt-staff-thead" aria-hidden="true">
                  <span>{t("dash.name")}</span>
                  <span>{t("dash.email")}</span>
                  <span>{t("dash.role")}</span>
                  <span />
                </div>
                {members.map(m => (
                  <div key={m.id} className="tt-staff-tr">
                    <span className="tt-staff-cell" title={m.full_name ?? ""}>
                      {(() => {
                        const RoleGlyph = ROLE_ICON[m.role];
                        return <RoleGlyph size={14} weight="bold" />;
                      })()}{" "}
                      {m.full_name ? (
                        <strong>{m.full_name}</strong>
                      ) : (
                        <span className="tt-muted">—</span>
                      )}
                    </span>
                    <span className="tt-staff-cell tt-muted" title={m.email}>
                      {m.email}
                    </span>
                    <select
                      className="tt-input tt-role-select"
                      value={m.role}
                      disabled={busy}
                      aria-label={t("dash.roleFor", { email: m.email })}
                      onChange={e => updateRole(m.id, e.target.value as StaffRole)}
                    >
                      {/* A member already in a role this tier no longer offers keeps
                          it shown, so the select never claims a role they lack. */}
                      {isFacturasOnlyRole(m.role) && <option value={m.role}>{t("dash.contador")}</option>}
                      {ALL_ROLES.filter(r => (roles.includes(r) && offered(r)) || r === m.role).map(r => (
                        <option key={r} value={r}>{t(`dash.${r}`)}</option>
                      ))}
                    </select>
                    <button
                      className="tt-iconbtn"
                      title={t("dash.removeLogin")}
                      disabled={busy}
                      onClick={() => setRemoving({ id: m.id, name: m.full_name || m.email })}
                    >
                      <DeleteIcon size={16} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <AddInDialog
              label={t("dash.sendInvite")}
              title={t("dash.sendInvite")}
              maxWidth={520}
            >
              {close => (
                <form
                  className="tt-prodform"
                  // Only close on success — closing on failure would throw
                  // away what they typed along with the error.
                  onSubmit={async e => {
                    if (await handleAdd(e)) close();
                  }}
                >
                  <input
                    className="tt-input"
                    type="email"
                    placeholder={t("dash.staffEmailPlaceholder")}
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    required
                  />
                  <label className="tt-field" style={{ maxWidth: 220 }}>
                    <span className="tt-mod-label">{t("dash.role")}</span>
                    <select
                      className="tt-input"
                      value={inviteRole}
                      onChange={e => setRole(e.target.value as StaffRole)}
                    >
                      {!inviteRole && <option value="" disabled>{t("apiErr.pickRole")}</option>}
                      {inviteRoles.map(r => (
                        <option key={r} value={r}>{t(ROLE_LABEL[r])}</option>
                      ))}
                    </select>
                  </label>
                  {ownersFull && roles.includes("owner") && (
                    <p className="tt-muted" style={{ fontSize: 12, margin: 0 }} data-owner-cap>
                      {t("apiErr.ownerCap", { n: MAX_STAFF_OWNERS })}
                    </p>
                  )}
                  <div className="tt-prodform-actions">
                    <button
                      type="submit"
                      className="tt-btn tt-btn-primary tt-btn-sm"
                      disabled={busy || !inviteRole}
                    >
                      {busy ? (
                        t("dash.sending")
                      ) : (
                        <>
                          <InviteIcon size={15} weight="bold" /> {t("dash.sendInvite")}
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </AddInDialog>
          </div>

          {children}
        </div>
      </div>
      <RemoveStaffDialog member={removing} busy={busy} onRemove={removeMember} onClose={() => setRemoving(null)} />
    </div>
  );
}
