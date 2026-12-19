import { isFacturasOnlyRole, type FACTURAS_ONLY_ROLE } from "@/lib/facturas-access";
import { FISCAL_KEYS } from "@/lib/fiscal-settings";
import { cache } from "react";
import type { User } from "@supabase/supabase-js";
import { currentUser } from "@/lib/current-user";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Restaurant } from "@/lib/types";

/**
 * The roles available in the staff picker and the current SQL constraint.
 *
 * The union said "cashier" and the runtime check in `getMembership` had its own
 * hand-written array that didn't, so a real cashier resolved to `kitchen` and
 * lost the bills screen — the fallback doing its job on a role that was
 * supposed to be known. Deriving the type from the list means adding a role is
 * one edit and the check cannot fall behind it.
 */
export const ROLES = ["owner", "manager", "waiter", "cashier", "kitchen", "support"] as const;

type ProvisionedRole = (typeof ROLES)[number];
export type Role = ProvisionedRole | typeof FACTURAS_ONLY_ROLE;

/**
 * Support resolves diners' complaints for one restaurant (owner design
 * 2026-12-04): it decides refunds and discounts up to the owner's limit and
 * reads orders and bills, and nothing else. Every other predicate here is
 * false for it, so a route that never heard of Support refuses it; the few
 * that serve it opt in by name.
 */
export const SUPPORTS = (role: Role): boolean => role === "support";

/** Owner + manager run the business (money, settings). Everyone else works a shift. */
export const MANAGES = (role: Role): boolean => role === "owner" || role === "manager";

/**
 * Owner only.
 *
 * It exists so a screen can say who it shows something to without comparing a
 * string by hand, and so the invariant test has something to hold on to when
 * it compares a page's gate with the table's policy.
 */
export const OWNS = (role: Role): boolean => role === "owner";

/**
 * The till and the floor: who deals with a diner and their money.
 *
 * Cashier and waiter carry the same permissions today, and that is on purpose —
 * the two jobs differ by where the person stands, not by what they are trusted
 * with. Naming them apart is what lets the two drift later without having to
 * work out afterwards which "waiter" meant the till.
 */
export const SERVES = (role: Role): boolean => role === "waiter" || role === "cashier";

/**
 * Who may take a payment at the table or write a debt off: everyone on the
 * floor, and nobody in the kitchen. It moves money out of the takings without
 * a processor involved, so it stays with the people who carry the card
 * machine — the API enforces the same rule.
 */
export const SETTLES = (role: Role): boolean => MANAGES(role) || SERVES(role);

/**
 * Opens a customer account, puts a bill on one, and collects it: the people
 * who take money, because putting food on an account is the same trust as
 * taking the money for it. Raising an account's ceiling is a manager's.
 */
export const KEEPS_ACCOUNTS = SETTLES;

/**
 * Who may move a ticket between kitchen stages.
 *
 * Waiters and cashiers run the floor and the till, not the pass: they mark an
 * order completed when they hand it over, but starting and finishing the
 * cooking is the kitchen's call.
 * Letting the floor drag tickets backwards would lose the kitchen's own record
 * of what it is working on.
 */
export const MOVES_ORDERS = (role: Role): boolean => MANAGES(role) || role === "kitchen";

/**
 * Who may take an order at the counter and charge for it.
 *
 * The cashier, because that is the job, and the two roles that can already do
 * everything. Not the waiter: they carry a card machine to a table, which is
 * settling a bill somebody else placed — a different act from ringing a sale
 * and sending it to the pass. Widen it here if a floor ever works both.
 *
 * Creating an order is deliberately its own permission rather than a corner of
 * SETTLES. Taking money for food already eaten and deciding what the kitchen
 * cooks are different powers, and a till that can invent orders is the one
 * worth naming on its own.
 */
/**
 * Who may take an order at a table.
 *
 * The waiter, which is the whole point — and management, who cover the floor
 * when it is busy. Not the cashier: they have the till, and a cashier walking
 * to a table is a different restaurant from the one this is for. Not the
 * kitchen, who cook what arrives.
 */
export const TAKES_TABLE_ORDERS = (role: Role): boolean =>
  MANAGES(role) || role === "waiter";

export const TAKES_COUNTER_ORDERS = (role: Role): boolean =>
  MANAGES(role) || role === "cashier";

/**
 * Who may write down the cash drawer's float and what is taken out of it: the
 * people who run the drawer. The cashier records what they take out; only a
 * manager may strike a record off again.
 */
export const HOLDS_THE_DRAWER = TAKES_COUNTER_ORDERS;

export interface Membership {
  restaurant: Restaurant;
  role: Role;
}

/**
 * The restaurant row as pages may see it: everything but its credentials.
 *
 * Pages hand `membership.restaurant` to client components, and a client
 * component's props travel to the browser whole. The `Restaurant` type leaves
 * `print_token` out, but a type removes nothing at runtime: every role, the
 * kitchen login included, received the printer's credential in the orders
 * page's payload, and it kept working after that person was removed. The
 * printer routes read the token themselves, by restaurant.
 */
function withoutCredentials(row: Restaurant): Restaurant {
  const restaurant: Restaurant & { print_token?: unknown } & Partial<Record<(typeof FISCAL_KEYS)[number], unknown>> = { ...row };
  delete restaurant.print_token;
  // Private ticket identity is loaded separately by owner-only server readers.
  for (const field of FISCAL_KEYS) delete restaurant[field];
  return restaurant;
}

/** A staff row with its restaurant pulled in by the same query. */
interface StaffRow {
  role: string;
  restaurant: Restaurant | null;
}

/**
 * Resolves which restaurant the logged-in user belongs to and as what: the
 * owner, a manager (menus/tables/orders), waiter, cashier, or kitchen (orders
 * board only). Null when logged out or unaffiliated.
 *
 * The two ways of belonging — founding owner via `restaurants.owner_id`, or a
 * `staff` row — are independent, so they are asked in parallel and the staff
 * side embeds its restaurant rather than fetching it afterwards. This used to
 * be three sequential queries where the first was a guaranteed miss for every
 * non-owner.
 *
 * Cached per request: the layout renders a navbar from this and the page
 * guards on it, and they should not each pay for the lookup.
 *
 * Still runs on the user-scoped client, so RLS applies exactly as before —
 * this is a round-trip change, not a permission change.
 *
 * Keep the verified auth user server-side; page membership props stay unchanged.
 */
export const getMembership = cache(async (): Promise<Membership | null> => (await getMember()).membership);

/**
 * The signed-in user and their membership, from one auth round trip.
 *
 * React's `cache` memoises inside a server-component render only; a route
 * handler gets no memo at all. The API guard used to call `getMembership()`
 * and then `currentUser()` for the email, which in a route is two calls to
 * the auth server, on every poll Pedidos makes.
 */
export const getMember = cache(async (): Promise<{ user: User | null; membership: Membership | null }> => {
  const user = await currentUser();
  return { user, membership: user ? await membershipOf(user) : null };
});

async function membershipOf(user: User): Promise<Membership | null> {

  // With the service key, and always scoped to the id that comes from the session.
  //
  // `restaurants` no longer shows its private columns to `authenticated`,
  // because a column grant applies to every row and this table's policy shows
  // them all on purpose — the menu hangs off a QR. The restaurant's own row is
  // read here instead, where the only possible filter is `user.id`, which comes
  // from the session cookie and never from the client.
  const db = createAdminClient();
  const [ownedRes, staffRes] = await Promise.all([
    db.from("restaurants").select("*").eq("owner_id", user.id).maybeSingle(),
    db
      .from("staff")
      .select("role, restaurant:restaurants(*)")
      .eq("user_id", user.id)
      .maybeSingle<StaffRow>(),
  ]);

  // A read that failed is not an answer. Returned as null it meant "a member of
  // nothing": in a database blip a signed-in owner was told the account had no
  // restaurant and to create a new one, every guarded page sent them to
  // /login, and every staff route answered "forbidden" — a waiter collecting
  // cash included. Thrown, a page reaches the error screen and its retry, and
  // a route answers 500, which the client words as "try again". Nothing is
  // granted either way.
  const failed = ownedRes.error ?? staffRes.error;
  if (failed) throw new Error(`membership lookup failed: ${failed.message}`);

  if (ownedRes.data) return { restaurant: withoutCredentials(ownedRes.data as Restaurant), role: "owner" };

  const staff = staffRes.data;
  if (!staff?.restaurant) return null;
  // Co-owners (staff role 'owner') get the full owner experience; other roles
  // map through directly. An unrecognised role falls back to the least
  // privileged one rather than being trusted.
  const role = staff.role;
  if (isFacturasOnlyRole(role)) return { restaurant: withoutCredentials(staff.restaurant), role };
  const knownRole = ROLES.find(known => known === role) ?? "kitchen";
  return { restaurant: withoutCredentials(staff.restaurant), role: knownRole };
}
