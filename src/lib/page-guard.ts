import { FACTURAS_PATH, isFacturasOnlyRole } from "@/lib/facturas-access";
import { redirect } from "next/navigation";
import { getMember, MANAGES, SETTLES, type Membership } from "@/lib/membership";
import { safeLoginNext } from "@/lib/login-next";

/**
 * Who may be on each dashboard screen, said once.
 *
 * It was written by hand across nine pages in two different shapes: some asked
 * for `currentUser()` and then the membership, others only the membership; some
 * sent people to `/login` and others to `/dashboard`. None of them was wrong —
 * all of them refused — but nine copies of a permission rule are nine places where the next
 * one gets written differently, and that is the exact shape of every bug in
 * this repo: two places that had to agree with nobody checking that they did.
 *
 * `currentUser()` was redundant: `getMembership()` already returns null with no session.
 *
 * Each returns the membership already checked, so the page carries on with
 * `membership.restaurant` without asking again — `getMembership` is cached per
 * request and costs no extra round trip.
 */

/**
 * Session and restaurant. Without those there is no dashboard to show.
 *
 * `next` is where sign-in should bring a signed-OUT visitor back to, and only
 * if `safeLoginNext` allows it. Someone signed in without a restaurant gets
 * plain `/login`: sign-in would send them straight back here, and round again.
 */
export async function requireMembership(next: string | null = null): Promise<Membership> {
  const { user, membership } = await getMember();
  if (!membership) {
    const back = user ? null : safeLoginNext(next);
    redirect(back ? `/login?next=${encodeURIComponent(back)}` : "/login");
  }
  if (isFacturasOnlyRole(membership.role)) redirect(FACTURAS_PATH);
  return membership;
}

/** Menus, tables, promotions, settings, analytics: owner and manager. */
export async function requireManager(): Promise<Membership> {
  const membership = await requireMembership();
  if (!MANAGES(membership.role)) redirect("/dashboard/orders");
  return membership;
}

/** Collecting and seeing bills: the whole floor, nobody from the kitchen. */
export async function requireSettles(next: string | null = null): Promise<Membership> {
  const membership = await requireMembership(next);
  if (!SETTLES(membership.role)) redirect("/dashboard/orders");
  return membership;
}

/** Team logins and the subscription: the owner's and nobody else's. */
export async function requireOwner(): Promise<Membership> {
  const membership = await requireMembership();
  if (membership.role !== "owner") redirect("/dashboard");
  return membership;
}
