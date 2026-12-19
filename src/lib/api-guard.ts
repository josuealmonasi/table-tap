import { isFacturasOnlyRole } from "@/lib/facturas-access";
import { getMember, MANAGES, TAKES_COUNTER_ORDERS, type Role } from "@/lib/membership";
import type { Restaurant } from "@/lib/types";
export { withinDecisionLimit } from "@/lib/support-queue";

/**
 * Who is calling a route, and which restaurant they are confined to.
 *
 * Every write in this app must be scoped to `restaurantId` — that scope is
 * the only thing standing between two tenants once a route reaches for the
 * secret key, which bypasses RLS. Routes used to each derive it their own way
 * (four different shapes, two of which re-queried `restaurants` and `staff`
 * by hand), and a route that derives its own security boundary is a route
 * that can get it subtly wrong.
 */
export interface Actor {
  restaurantId: string;
  role: Role;
  /** Recorded in the activity log; the fallback only shows if a token has no email. */
  email: string;
}

interface OwnerActor extends Actor {
  userId: string;
}

/** One auth round trip: a route handler gets no `cache` memo, so asking twice paid twice. */
async function member(): Promise<{ actor: Actor; restaurant: Restaurant; userId: string } | null> {
  const { user, membership } = await getMember();
  if (!user || !membership || isFacturasOnlyRole(membership.role)) return null;
  return {
    actor: { restaurantId: membership.restaurant.id, role: membership.role, email: user.email ?? "staff" },
    restaurant: membership.restaurant,
    userId: user.id,
  };
}

async function resolve(): Promise<Actor | null> {
  return (await member())?.actor ?? null;
}

/**
 * Any member who works a shift — the floor and the kitchen included. Not
 * Support: it works no shift, and a route that wants it says so by name.
 */
export async function actingStaff(): Promise<Actor | null> {
  const actor = await resolve();
  return actor && actor.role !== "support" ? actor : null;
}

/** Any shift role, with the restaurant already loaded by the membership lookup. */
export async function actingStaffWithRestaurant(): Promise<{ actor: Actor; restaurant: Restaurant; userId: string } | null> {
  const found = await member();
  return found && found.actor.role !== "support" ? { actor: found.actor, restaurant: found.restaurant, userId: found.userId } : null;
}

/**
 * Anyone who handles the table's money in person: owner, manager, waiter.
 *
 * Not the kitchen. Marking a bill paid in cash, or writing one off, moves
 * money out of the takings without a payment processor anywhere near it —
 * that is a floor decision, and a kitchen login (often a shared screen on a
 * pass) is the last place it should be reachable from.
 */
export async function actingFrontOfHouse(): Promise<Actor | null> {
  const actor = await resolve();
  return actor && actor.role !== "kitchen" && actor.role !== "support" ? actor : null;
}

/**
 * The floor, with the user id: for money the database checks the role of
 * again as it commits (a balance payment).
 */
export async function actingFrontOfHouseMember(): Promise<OwnerActor | null> {
  const found = await member();
  return found && found.actor.role !== "kitchen" && found.actor.role !== "support"
    ? { ...found.actor, userId: found.userId } : null;
}

/**
 * Who may add or take back stamps by hand, and look a card up to do it:
 * owner, manager, or Support (backlog 115). Not the floor: a waiter stamps a
 * visit against a sale, never a stamp with only a reason behind it.
 */
export async function actingCardKeeper(): Promise<Actor | null> {
  const actor = await resolve();
  return actor && (MANAGES(actor.role) || actor.role === "support") ? actor : null;
}

/**
 * Who hands a pickup over at the counter: owner, manager, cashier. With the
 * user id, so the database rereads the role as the handoff commits.
 */
export async function actingCounter(): Promise<OwnerActor | null> {
  const found = await member();
  return found && TAKES_COUNTER_ORDERS(found.actor.role) ? { ...found.actor, userId: found.userId } : null;
}

/** Owner or manager: menus, promotions, settings, refunds. */
export async function actingManager(): Promise<Actor | null> {
  const actor = await resolve();
  return actor && MANAGES(actor.role) ? actor : null;
}

/** A manager and their own restaurant's row, from the same single lookup. */
export async function actingManagerWithRestaurant(): Promise<{ actor: Actor; restaurant: Restaurant; userId: string } | null> {
  const found = await member();
  return found && MANAGES(found.actor.role) ? found : null;
}

/**
 * Owner only — founding owner or co-owner, which `getMembership` already
 * collapses into the same role. Used where the decision is the owner's alone:
 * staff logins and connecting a bank account.
 */
export async function actingOwner(): Promise<OwnerActor | null> {
  const found = await member();
  return found?.actor.role === "owner" ? { ...found.actor, userId: found.userId } : null;
}

/**
 * Who may decide a refund or discount request: owner, manager, or Support
 * (owner design 2026-12-04). Support's decisions are capped by the owner's
 * `support_limit`; check each amount with `withinDecisionLimit`.
 */
export async function actingDecider(): Promise<{ actor: OwnerActor; limit: number | null } | null> {
  const found = await member();
  if (!found) return null;
  // The user id lets the database check Support's role and limit itself (sweep-support 1-4).
  const actor = { ...found.actor, userId: found.userId };
  if (MANAGES(found.actor.role)) return { actor, limit: null };
  if (found.actor.role !== "support") return null;
  const raw = Number((found.restaurant as { support_limit?: unknown }).support_limit);
  // An unreadable limit is no limit to trust: Support decides nothing.
  return { actor, limit: Number.isFinite(raw) && raw >= 0 ? raw : 0 };
}

