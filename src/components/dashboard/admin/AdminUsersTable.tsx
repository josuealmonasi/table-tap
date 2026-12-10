"use client";

import { useT } from "@/lib/i18n/context";
import { planLabel } from "@/lib/plan";
import { DeleteIcon, EditIcon } from "@/components/ui/icons";
import { SEP } from "@/lib/separator";
import type { AdminUserRow } from "./AdminPanel";

interface AdminUsersTableProps {
  users: AdminUserRow[];
  adminUserId: string;
  busy: boolean;
  /** Off inside a restaurant's own row, where the column would only repeat it. */
  showRestaurant: boolean;
  onEdit: (user: AdminUserRow) => void;
  onDelete: (user: AdminUserRow) => void;
}

const ROLE_KEY: Record<AdminUserRow["role"], string> = {
  admin: "admin.platformAdmin",
  owner: "dash.owner",
  manager: "dash.manager",
  waiter: "dash.waiter",
  cashier: "dash.cashier",
  kitchen: "dash.kitchen",
  support: "admin.roleSupport",
  contador: "dash.contador",
  none: "",
};

/**
 * Logins with their edit and delete actions. One component for both places a
 * login is listed (a restaurant's team and the logins with no restaurant), so
 * the actions cannot drift apart.
 */
export default function AdminUsersTable({ users, adminUserId, busy, showRestaurant, onEdit, onDelete }: AdminUsersTableProps) {
  const t = useT();
  const row = showRestaurant ? "tt-admin-tr" : "tt-admin-tr tt-admin-tr--team";
  if (!users.length) return <p className="tt-muted" style={{ margin: "var(--tt-space-2) 0", fontSize: 13 }}>{t("admin.noTeam")}</p>;
  return (
    <div className="tt-admin-table">
      <div className={`${row} tt-staff-thead`} aria-hidden="true">
        <span>{t("dash.email")}</span>
        <span>{t("dash.name")}</span>
        <span>{t("dash.role")}</span>
        {showRestaurant && <span>{t("admin.restaurant")}</span>}
        <span />
      </div>
      {users.map(u => (
        <div key={u.user_id} className={row}>
          <span className="tt-staff-cell" title={u.email}>
            <strong>{u.email}</strong>
          </span>
          <span className="tt-staff-cell tt-muted" title={u.full_name ?? ""}>
            {u.full_name ?? "—"}
          </span>
          <span className="tt-admin-role">{ROLE_KEY[u.role] ? t(ROLE_KEY[u.role]) : "—"}</span>
          {showRestaurant && (
            <span className="tt-staff-cell tt-muted" title={u.restaurant_name ?? ""}>
              {u.restaurant_name ?? "—"}
              {u.plan && <>{SEP}{planLabel(u.plan)}</>}
            </span>
          )}
          {u.user_id === adminUserId ? (
            <span className="tt-muted" style={{ fontSize: 11 }}>{t("admin.you")}</span>
          ) : (
            <span style={{ display: "flex", gap: 2 }}>
              <button type="button" className="tt-iconbtn" title={t("admin.editLogin")} aria-label={t("admin.editLogin")}
                disabled={busy} onClick={() => onEdit(u)}>
                <EditIcon size={16} />
              </button>
              <button type="button" className="tt-iconbtn" title={t("admin.deleteLogin")} aria-label={t("admin.deleteLogin")}
                disabled={busy} onClick={() => onDelete(u)}>
                <DeleteIcon size={16} />
              </button>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
