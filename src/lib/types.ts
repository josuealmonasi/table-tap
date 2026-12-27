import type { MenuSchedule } from "@/lib/menu-schedule";
// Shared types matching the database schema.

export type Modifier = {
  label: string;
  type: "single" | "multi";
  options: string[];
  /**
   * The customer must pick before the item can be added. Optional so every
   * modifier already stored without the field keeps working — absent reads as
   * false, which is how they behaved before this existed.
   */
  required?: boolean;
};

export type MenuItem = {
  id: string;
  restaurant_id: string;
  menu_id: string | null;
  category_id: string | null;
  name: string;
  description: string | null;
  price: number;
  emoji: string;
  image_url: string | null;
  popular: boolean;
  available: boolean;
  is_addon: boolean;
  modifiers: Modifier[];
  /** Dietary / allergen tag keys (see src/lib/dietary.ts). */
  dietary: string[];
  /** % off the base price (0 = full price). Extras are never discounted. */
  discount_pct: number;
  /**
   * Needs no preparation: a bottled drink, a packaged snack, a bag of beans.
   * It stays off the kitchen ticket, and a counter sale of nothing but these
   * is finished the moment it is rung up, because the cashier just handed it
   * over. Ordering one from a table changes nothing — somebody still has to
   * carry it there.
   */
  skips_kitchen: boolean;
  /**
   * Units left, or null when this dish is not counted. Null is the default and
   * leaves `available` exactly as it was: a switch somebody flips by hand.
   */
  stock?: number | null;
  stock_epoch?: number;
  /**
   * Set when the count — not a person — took the dish off the menu, so that
   * giving the stock back can put it on again without overriding a decision
   * the restaurant made itself.
   */
  stock_auto_off?: boolean;
  sort_order: number;
};

export type Category = {
  id: string;
  restaurant_id: string;
  menu_id: string | null;
  name: string;
  sort_order: number;
  /** Where its dishes are made: the kitchen (default) or the bar. */
  station?: "kitchen" | "bar";
};

/** A named menu (e.g. "Breakfast", "Dinner"). Each owns its own categories,
 *  products and extras. `active` controls whether customers see it. */
export type Menu = {
  id: string;
  restaurant_id: string;
  name: string;
  active: boolean;
  sort_order: number;
  /** Optional opening hours; null means the switch decides. */
  schedule?: MenuSchedule | null;
};

export type Restaurant = {
  id: string;
  name: string;
  tagline: string | null;
  /** Emoji standing in for the restaurant. Optional — null means show none. */
  logo: string | null;
  /** Uploaded mark. Takes precedence over the emoji when present. */
  logo_url?: string | null;
  currency: string;
  service_pct: number;
  service_enabled: boolean;
  accepting_orders: boolean;
  /** Set while a platform admin has the restaurant suspended: no new sales. */
  suspended_at?: string | null;
  stock_email?: unknown;
  suspended_reason?: string | null;
  /** IVA %, already included in menu prices (0 = no tax shown). */
  tax_pct: number;
  /** The most Support may decide on one request; above it a manager decides. Owner only. */
  support_limit?: number;
  /** Show the net + IVA split to customers, or just the total. */
  tax_show_breakdown: boolean;
  /** IANA zone the menu schedules are evaluated in. Only the dashboard reads
   *  it — the customer payload stays as narrow as it was. */
  timezone?: string;
  /** Cover photo above the menu header. Null until one is uploaded. */
  cover_url?: string | null;
  /** Whether to show it. Off by default, so nothing changes until asked. */
  cover_enabled?: boolean;
  /**
   * The food may leave before it is paid for: at a table the bill stays open
   * to the end, on the general QR the customer collects at the till. Off by
   * default, and only on the paid plans — see `allows_deferred_payment`.
   */
  allow_pay_later?: boolean;
  /**
   * May a table divide its own bill?
   *
   * On by default. It gates the OFFER, not the maths: with no Stripe account
   * the shares cannot be charged to a card, so they are a division the table
   * shows the waiter, who collects each one on the calculator.
   */
  split_enabled?: boolean;
  /** Customers ask for their invoice here. On by default; off, tickets carry no link. */
  factura_requests_enabled?: boolean;
  /** Where a customer asks instead, shown on the invoice page. */
  factura_contact?: string | null;
  /**
   * Whether the restaurant can take cards right now.
   *
   * Derived on the server from their Stripe account: the diner does not read
   * those columns and should not. Without this the cart offered "Ir a pagar" as
   * the main action to restaurants with no connected account, and the only way
   * to find out was to tap it and get a 409.
   */
  cards_enabled?: boolean;
  /**
   * Whether a diner may type a coupon. Derived on the server from the plan:
   * a restaurant that moved to a tier without coupons still has its codes,
   * and checkout refuses every one of them.
   */
  coupons_enabled?: boolean;
  /** The restaurant's connected account. Reaches the dashboard only, never the diner. */
  stripe_account_id?: string | null;
  stripe_charges_enabled?: boolean | null;
  /** Warn owner and managers when a tracked dish runs low. */
  low_stock_alerts_enabled?: boolean;
  /** The count at or below which that warning is raised. */
  low_stock_threshold?: number;
  /** Board: amber past this many minutes waiting, red past the late one. */
  ticket_warn_minutes?: number;
  ticket_late_minutes?: number;
  badges_enabled?: boolean;
  /** The menu's combos and offers tab. On by default. */
  deals_tab_enabled?: boolean;
  /**
   * Print every order that reaches the pass, in the kitchen. Off by default:
   * the printer has to be set up before the switch means anything.
   *
   * The printer's own address is deliberately NOT on this type. It is that
   * printer's whole credential, it is not in any column grant, and a page that
   * never receives it cannot leak it.
   */
  auto_print_kitchen?: boolean;
  /** The ticket's typeface (ticket-font-ids.ts). */
  ticket_font?: string;
  /** The till prints the customer's ticket on every charge. Off by default: paperless. */
  print_ticket_at_till?: boolean;
  /** Which version of the terms this restaurant's owner accepted. */
  terms_version?: string | null;
  /** The subscription tier this restaurant is on. */
  plan?: string | null;
  /** Where the subscription stands. `locked` makes the dashboard read-only. */
  plan_status?: string | null;
  /** When a free trial with no card ends; it then falls back to Carta. */
  trial_ends_at?: string | null;
  /** Set once Stripe bills this restaurant. */
  stripe_subscription_id?: string | null;
  /** An admin-assigned tier awaiting payment by `trial_ends_at` (admin-tier.ts). */
  tier_assignment_id?: string | null;
};

export type RestaurantTable = {
  id: string;
  restaurant_id: string;
  label: string;
  /**
   * The key the diner's QR carried (`?k=`), echoed back on a waiter call. It
   * is what the phone brought, never read from the table: handing the stored
   * key to every page view would let a stale QR learn the new one.
   */
  qrKey?: string;
  /** How many people it seats; null or absent when nobody has said. */
  seats?: number | null;
};

export type OrderStatus =
  "pending_payment" | "received" | "preparing" | "ready" | "completed" | "cancelled";

// A chosen extra (add-on item) snapshot on a line item.
export type OrderExtra = {
  id: string;
  name: string;
  emoji: string;
  price: number;
};

// A single line item snapshot stored on the order.
/** One item inside a combo, kept on the line so the kitchen ticket lists it. */
export type ComboComponent = {
  /** Preparation facts from the menu, kept per plate so mixed bundles reach both stations. */
  station?: "bar";
  skipsKitchen?: boolean;
  itemId: string;
  name: string;
  emoji: string;
  qty: number;
  /**
   * Choices made for this component of the bundle. A combo is several dishes
   * sold as one line, so "no onions" has to attach to the burger rather than
   * to the deal — the kitchen needs to know which plate it applies to.
   */
  mods?: Record<string, string | string[]>;
  /**
   * Paid additions for this component. These are charged on top of the bundle
   * price: the deal fixes what the dishes cost, not what an oat-milk upgrade
   * costs. They are also copied onto the cart line's own `extras`, which is
   * what the pricing engine actually sums.
   */
  extras?: OrderExtra[];
};

export type OrderLineItem = {
  itemId: string;
  name: string;
  emoji: string;
  price: number; // base unit price (before extras)
  qty: number;
  mods: Record<string, string | string[]>;
  extras?: OrderExtra[];
  notes?: string;
  /** % off the base price at the time of ordering (0/absent = full price). */
  discountPct?: number;
  /** Whole line after item/quantity promotions, before bill-wide discounts; frozen at sale. */
  promotionRevenue?: number;
  /**
   * This line needs no preparation — a bottled drink, a packaged snack. Copied
   * from the menu row when the order is written rather than looked up later,
   * the same way `name` and `price` are: what the kitchen was told to make
   * must not change because somebody edited the menu afterwards.
   */
  skipsKitchen?: boolean;
  /**
   * Made at the bar rather than the kitchen — copied from the dish's section
   * when the order is written, like `skipsKitchen`. Absent means the kitchen.
   */
  station?: "bar";
  /** Set when this line is a combo package; `price` is then the combo price. */
  comboId?: string;
  components?: ComboComponent[];
  /**
   * What a combo's components would cost separately. Display only — it lets
   * the cart strike the regular price the way the menu card does. Money is
   * always re-derived server-side from `price`, never from this.
   */
  comboRegular?: number;
};

/** Unit price including selected extras (before quantity). */
export function lineUnitPrice(item: { price: number; extras?: OrderExtra[] }): number {
  return item.price + (item.extras?.reduce((sum, e) => sum + e.price, 0) ?? 0);
}

/** How the food leaves; a pickup has no table, sitting or account (schema.sql). */
export type OrderFulfilment = "standard" | "pickup";

export type Order = {
  /** The server-verified member that placed a table order. */
  diner?: string | null;
  /** Retained payment coverage, supplied by the server for bill display. */
  collected?: number;
  collected_tip?: number;
  id: string;
  restaurant_id: string;
  table_id: string | null;
  table_label: string | null;
  status: OrderStatus;
  /** The stations that have finished their part (see src/lib/stations.ts). */
  stations_ready?: string[];
  /** The preparation cycle; sending the ticket back starts a new one. */
  prep_revision?: number;
  subtotal: number;
  service_fee: number;
  /** When a card checkout for this order last went to Stripe (see service-reprice). */
  card_checkout_at?: string | null;
  tip: number;
  tax_pct: number;
  total: number;
  currency: string;
  items: OrderLineItem[];
  note: string | null;
  /** The name a walk-in gave at the counter. Null at a table. */
  customer_name?: string | null;
  pay_method: string | null;
  paid: boolean;
  /** Served but never paid for; out of revenue, and no longer owed. */
  written_off?: boolean;
  /** On a customer's account: delivered, owed by the account, not the table. */
  account_id?: string | null;
  /** 'pickup' is ordered ahead and prepaid online: never a debt (orders.fulfilment). */
  fulfilment?: OrderFulfilment;
  /** The coupon this order was priced with, if any — it can't take another. */
  coupon_code?: string | null;
  /** What came off this order, whether at checkout or from the floor later. */
  discount?: number | null;
  stripe_payment_intent: string | null;
  stripe_refund_id: string | null;
  created_at: string;
};

// A customer's tap of "call waiter" / "request bill" from a table QR.
export type ServiceRequest = {
  id: string;
  restaurant_id: string;
  table_id: string | null;
  table_label: string;
  /** 'pay' means the table wants to settle in person. */
  kind: "waiter" | "bill" | "pay";
  status: "open" | "done";
  created_at: string;
};

// The ticket code is built in order-code.ts; re-exported for its many readers.
export { orderCode } from "@/lib/order-code";
