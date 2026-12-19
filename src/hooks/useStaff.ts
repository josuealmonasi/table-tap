"use client";

import { useState } from "react";
import useSWR from "swr";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import type { Role } from "@/lib/membership";

// Every role the app knows, from its one list. A hand-written union here
// missed Support for a night: the team list rendered a Support member with no
// icon and the whole Equipo page crashed. Now a new role cannot reach the
// list without a label and an icon, because tsc refuses the maps without it.
export type StaffRole = Role;

/** A staff login row as the owner sees it. */
/** What a removal reset, when asked to: shown once so it can be handed on. */
export interface RemovalResult {
  printerToken?: string | null;
  printerReset?: boolean;
  accounts?: { id: string; name: string; code: string }[];
  accountsReset?: boolean;
}

export interface StaffMember {
  id: string;
  email: string;
  role: StaffRole;
  created_at: string;
  /** From the member's own profile page, when they've filled it in. */
  full_name?: string;
}

/** Staff rows plus each member's profile name (when they've filled it in). */
async function fetchMembers(restaurantId: string): Promise<StaffMember[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("staff")
    .select("id, email, role, created_at, user_id")
    .eq("restaurant_id", restaurantId)
    .order("created_at");
  if (error) throw error;
  const rows = (data as (StaffMember & { user_id: string })[]) ?? [];
  if (rows.length === 0) return [];

  // Names live in profiles (the owner may read their staff's rows under RLS).
  const { data: profiles, error: profileError } = await supabase
    .from("profiles")
    .select("user_id, full_name")
    .in(
      "user_id",
      rows.map(r => r.user_id),
    );
  if (profileError) throw profileError;
  const names = new Map(
    ((profiles as { user_id: string; full_name: string }[]) ?? []).map(p => [
      p.user_id,
      p.full_name,
    ]),
  );
  return rows.map(({ user_id, ...rest }) => ({
    ...rest,
    full_name: names.get(user_id) || undefined,
  }));
}

/**
 * The owner's staff list. Reads via the RLS-scoped client; add/remove go
 * through /api/staff because creating/deleting logins needs the secret key.
 */
export function useStaff(restaurantId: string) {
  const t = useT();
  const { data, error, isLoading: loading, mutate } = useSWR(
    ["staff", restaurantId],
    ([, id]) => fetchMembers(id),
  );
  const members = data ?? [];
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function refresh(): Promise<void> {
    // The invite already succeeded; a failed list read must not invite twice.
    await mutate().catch(() => undefined);
  }

  async function addMember(email: string, role: StaffRole): Promise<boolean> {
    setBusy(true);
    try {
      const res = await fetch("/api/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, role }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error ?? t("apiErr.staffAdd"), "error");
        return false;
      }
      toast(t("done.inviteSentTo", { email }));
      await refresh();
      return true;
    } catch {
      toast(t("done.networkError"), "error");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function updateRole(id: string, role: StaffRole): Promise<void> {
    setBusy(true);
    try {
      const res = await fetch("/api/staff", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, role }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error ?? t("apiErr.staffRole"), "error");
        return;
      }
      toast(t("done.roleUpdated"));
      await mutate(prev => prev?.map(m => (m.id === id ? { ...m, role } : m)), { revalidate: false });
    } catch {
      toast(t("done.networkError"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(
    id: string, options: { resetPrinter?: boolean; resetAccounts?: boolean } = {},
  ): Promise<RemovalResult | null> {
    setBusy(true);
    try {
      const res = await fetch("/api/staff", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...options }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error ?? t("apiErr.loginRemove"), "error");
        return null;
      }
      toast(t("done.loginRemoved"));
      await mutate(prev => prev?.filter(m => m.id !== id), { revalidate: false });
      return data as RemovalResult;
    } catch {
      toast(t("done.networkError"), "error");
      return null;
    } finally {
      setBusy(false);
    }
  }

  return { members, loading, error, refresh, busy, addMember, updateRole, removeMember };
}
