/**
 * Every way an order comes into being, and who decides each precondition.
 *
 * `guardOrder` (order-guard.ts) runs the app-side checks; this table is the one
 * place a channel is excused from one. Each precondition is decided per
 * channel as a guard step, as SQL (the closing trigger, the stock and the
 * sitting lock taken inside the writer's own transaction), or as exempt with
 * the reason. `steps` is the order the guard runs them in for that channel;
 * the guard refuses to run a step before the ones listed ahead of it.
 */

export const ORDER_PRECONDITIONS = [
  "notSuspended", "notClosing", "planAllows", "menuOpen", "itemAvailable",
  "standaloneDish", "pricesVerified", "catalogCurrent", "stockReserved", "sittingLocked",
] as const;
export type OrderPrecondition = typeof ORDER_PRECONDITIONS[number];

export type OrderChannel = "diner" | "waiter" | "till" | "offline" | "upload" | "recover";

/**
 * access  plan and role, before the request is read (staff channels);
 * method  what the payment method needs: pay-later, a card account, an open account;
 * state   the restaurant row: closing, suspended, accepting, the diner's plan, a menu open now;
 * lines   the cart from the database: available, on an open menu, no extra sold alone, DB prices;
 * intake  an offline receipt: frozen, off the till tier or suspended sends it to a manager;
 * prices  an offline receipt repriced on today's menu: changed prices send it to a manager.
 */
export type GuardStep = "access" | "method" | "state" | "lines" | "intake" | "prices";

export type ChannelRule =
  | { by: GuardStep[] }
  | { sql: string }
  | { exempt: string };

export interface ChannelPolicy {
  steps: GuardStep[];
  /** Whether each step requires the ones listed before it on the same guard. */
  ordered: boolean;
  /** False when the channel only queues a receipt for a manager and never rings a sale. */
  rings: boolean;
  rules: Record<OrderPrecondition, ChannelRule>;
}

const CLOSING_TRIGGER = "the orders closing trigger (PT423), answered by guard.refuseClosing";
const COUNTER = "counter sale: no table, no sitting";

export const ORDER_CHANNELS: Record<OrderChannel, ChannelPolicy> = {
  // Plan after closing and suspension, as checkout always has: a lapsed
  // subscription never reaches the diner, so there is no access step.
  diner: {
    steps: ["state", "method", "lines"], ordered: true, rings: true,
    rules: {
      notSuspended: { by: ["state"] }, notClosing: { by: ["state"] }, planAllows: { by: ["state", "method"] },
      menuOpen: { by: ["state"] }, itemAvailable: { by: ["lines"] }, standaloneDish: { by: ["lines"] },
      pricesVerified: { by: ["lines"] },
      catalogCurrent: { sql: "the order writer checks the quote revision and open menu hours" },
      stockReserved: { sql: "create_pay_now_order_v1 and create_online_order_intent_v2 reserve stock inside the order transaction" },
      sittingLocked: { sql: "create_pay_now_order_v1 and create_diner_order_intent_v2 hold the sitting for share" },
    },
  },
  waiter: {
    steps: ["access", "state", "lines"], ordered: true, rings: true,
    rules: {
      notSuspended: { by: ["state"] }, notClosing: { by: ["state"] }, planAllows: { by: ["access"] },
      menuOpen: { by: ["state"] }, itemAvailable: { by: ["lines"] }, standaloneDish: { by: ["lines"] },
      pricesVerified: { by: ["lines"] },
      catalogCurrent: { sql: "the order writer checks the quote revision and open menu hours" },
      stockReserved: { sql: "the deferred order writer reserves stock inside the order transaction" },
      sittingLocked: { sql: "the deferred order writer holds the sitting for share" },
    },
  },
  // The open-accounts tier is asked once the body names the method, before
  // the ticket replay and the restaurant row, as the till always has.
  till: {
    steps: ["access", "method", "state", "lines"], ordered: true, rings: true,
    rules: {
      notSuspended: { by: ["state"] }, notClosing: { by: ["state"] }, planAllows: { by: ["access", "method"] },
      menuOpen: { by: ["state"] }, itemAvailable: { by: ["lines"] }, standaloneDish: { by: ["lines"] },
      pricesVerified: { by: ["lines"] },
      catalogCurrent: { sql: "the order writer checks the quote revision and open menu hours" },
      stockReserved: { sql: "reserve_stock inside ring_pos_sale_v2 / ring_pos_account_v2" },
      sittingLocked: { exempt: COUNTER },
    },
  },
  // Intake runs in receiveOffline and prices in ringOffline, each on its own
  // guard: a held receipt is also rung directly, so prices cannot require intake.
  offline: {
    steps: ["intake", "prices"], ordered: false, rings: true,
    rules: {
      notSuspended: { by: ["intake"] }, notClosing: { sql: CLOSING_TRIGGER }, planAllows: { by: ["intake"] },
      menuOpen: { exempt: "the sale already happened; currentOfflinePrice waives closed menus by design" },
      itemAvailable: { exempt: "the sale already happened; currentOfflinePrice waives sold-out by design" },
      standaloneDish: { by: ["prices"] }, pricesVerified: { by: ["prices"] },
      catalogCurrent: { exempt: "offline receipt pricing uses its own acceptance revision" },
      stockReserved: { sql: "take_stock_floor inside ring_pos_sale_v2, called by record_offline_sale" },
      sittingLocked: { exempt: COUNTER },
    },
  },
  upload: {
    steps: ["intake"], ordered: true, rings: false,
    rules: {
      notSuspended: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      notClosing: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      planAllows: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      menuOpen: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      itemAvailable: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      standaloneDish: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      pricesVerified: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      catalogCurrent: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      stockReserved: { exempt: "queue only: nothing is rung; a manager approves it through recover" },
      sittingLocked: { exempt: COUNTER },
    },
  },
  // Manager-approved (the access step), audited, and available after a tier
  // ends or a suspension: it recovers money already collected.
  recover: {
    steps: ["access", "prices"], ordered: true, rings: true,
    rules: {
      notSuspended: { exempt: "recovers money already collected; available after a tier ends or a suspension" },
      notClosing: { sql: `${CLOSING_TRIGGER}; it lets exactly an approved queued receipt through` },
      planAllows: { exempt: "recovers money already collected; does not reopen the till for new sales" },
      menuOpen: { exempt: "the sale already happened" },
      itemAvailable: { exempt: "the sale already happened" },
      standaloneDish: { exempt: "records the receipt's own lines as collected, never sells from today's menu" },
      pricesVerified: { exempt: "a manager accepts the collected price; the approval and reason are recorded" },
      catalogCurrent: { exempt: "the manager records the collected price of a sale that already happened" },
      stockReserved: { sql: "take_stock_floor inside ring_pos_sale_v2, called by record_offline_sale" },
      sittingLocked: { exempt: COUNTER },
    },
  },
};
