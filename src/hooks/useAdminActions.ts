"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import type { TierAssignment } from "@/components/dashboard/admin/AdminTierDialog.react-component";
import type { RestaurantBilling } from "@/lib/admin-billing-summary";

interface PlanResponse {
  billingState?: RestaurantBilling | null;
  emailed?: boolean;
}

export interface NewUserInput {
  email: string;
  password: string;
  role: "admin" | "owner" | "manager" | "kitchen";
  restaurantId?: string;
  restaurantName?: string;
}

/** Platform-admin mutations; the page's server data refreshes after each. */
export function useAdminActions() {
  const t = useT();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function call<T = object>(
    path: string,
    method: string,
    body: unknown,
    okMsg: string | ((result: T) => string),
    refreshOnFailure = false,
  ): Promise<T | null> {
    setBusy(true);
    try {
      const res = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error ?? t("apiErr.generic"), "error");
        return null;
      }
      toast(typeof okMsg === "function" ? okMsg(data) : okMsg);
      if (!refreshOnFailure) router.refresh();
      return data;
    } catch {
      toast(t("done.networkError"), "error");
      return null;
    } finally {
      if (refreshOnFailure) router.refresh();
      setBusy(false);
    }
  }

  async function submit(path: string, method: string, body: unknown, message: string, refreshOnFailure = false): Promise<boolean> {
    return (await call(path, method, body, message, refreshOnFailure)) !== null;
  }

  return {
    busy,
    createUser: (input: NewUserInput) =>
      submit("/api/admin/users", "POST", input, t("admin.loginCreated")),
    updateUser: (input: {
      userId: string;
      fullName?: string;
      email?: string;
      password?: string;
      role?: string;
    }) => submit("/api/admin/users", "PATCH", input, t("admin.loginUpdated")),
    transferOwner: (restaurantId: string, userId: string, doneMsg: string) =>
      submit("/api/admin/restaurants/owner", "POST", { id: restaurantId, userId }, doneMsg),
    deleteUser: (userId: string) =>
      submit("/api/admin/users", "DELETE", { userId }, t("admin.loginDeleted")),
    deleteRestaurant: (id: string) =>
      submit("/api/admin/restaurants", "DELETE", { id }, t("admin.restaurantDeleted"), true),
    schedulePrice: (plan: string, newPrice: number, effectiveAt: string, doneMsg: string) =>
      submit("/api/admin/plan-price-changes", "POST", { plan, newPrice, effectiveAt }, doneMsg),
    suspend: (id: string, reason: string, doneMsg: string) =>
      submit("/api/admin/restaurants/suspend", "POST", { id, reason }, doneMsg),
    changeTrial: (id: string, endsAt: string | null, doneMsg: string) =>
      submit("/api/admin/restaurants/trial", "PATCH", { id, endsAt }, doneMsg),
    // suspendedAt is required: the server refuses a lift that names no suspension.
    liftSuspension: (id: string, doneMsg: string, suspendedAt: string) =>
      submit("/api/admin/restaurants/suspend", "DELETE", { id, suspendedAt }, doneMsg),
    movePlan: (id: string, doneMsg: string, choice: TierAssignment) =>
      call<PlanResponse>("/api/admin/restaurants", "PATCH", { id, ...choice }, result => (
        choice.billing === "payment_link" && result.emailed === false ? t("admin.tierLinkNotSent") : doneMsg
      ), true),
  };
}
