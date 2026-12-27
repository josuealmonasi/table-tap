"use client";

import { useTableMembership } from "@/hooks/useTableMembership";
import PendingAttempt from "@/components/ui/PendingAttempt.react-component";
import TableJoinNotice from "./table-join-notice.react-component";
import WaitlistNotice from "./WaitlistNotice.react-component";
import { useT } from "@/lib/i18n/context";
import { useEffect, useMemo, useState } from "react";
import {
  type Category,
  type MenuItem,
  type Restaurant,
  type RestaurantTable,
} from "@/lib/types";
import type { CartPromo } from "@/lib/pricing";
import type { Combo } from "@/lib/promotions";
import { useCart } from "@/hooks/useCart";
import { recallDinerName } from "@/lib/diner-name";
import MenuScreen from "./MenuScreen.react-component";
import DishOverlays from "./DishOverlays.react-component";
import CartOverlay from "./CartOverlay.react-component";
import NoticeModal from "./NoticeModal.react-component";
import OwingElsewhereModal from "./OwingElsewhereModal.react-component";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import { DietaryTagsProvider } from "@/components/DietaryTagsContext.react-component";
import type { StoredDietaryTag } from "@/lib/dietary";
import { useMenuFreshness } from "@/hooks/useMenuFreshness";
import { useTableBill } from "@/hooks/useTableBill";
import { useReceiptOffer } from "@/hooks/useReceiptOffer";
import { useUsualOrder } from "@/hooks/useUsualOrder";
import { useTrackedOrders } from "@/hooks/useTrackedOrders";
import { useUpsell } from "@/hooks/useUpsell";
import { useCheckout } from "@/hooks/useCheckout";
import { useCartTotals } from "@/hooks/useCartTotals";
import { useOrderingScreens } from "@/hooks/useOrderingScreens";
import LoyaltyOffer from "./LoyaltyOffer.react-component";
import type { LoyaltyOfferInfo } from "@/lib/loyalty/offer";
import { useSitting } from "@/hooks/useSitting";
import BillSheet from "./BillSheet.react-component";
import type { PlaceIdentity } from "@/lib/place-identity";
import ReceiptPrompt from "./ReceiptPrompt.react-component";
import TrackerOverlay from "./TrackerOverlay.react-component";
import type { TrackedOrder } from "@/lib/order-tracking";
import { takePaidCardLines } from "@/lib/card-checkout-lines";
import { usePickupMode } from "@/hooks/usePickupMode";
import type { PickupOffer } from "@/lib/pickup-mode";

/**
 * The QR-target customer app. Owns which screen is showing and the cart, and
 * delegates rendering to MenuScreen / ItemDetailScreen / CartScreen.
 */
export default function OrderingApp({
  restaurant,
  table,
  categories,
  items,
  extras,
  extrasByProduct,
  combos = [],
  promos = [],
  ratings = {},
  closedNow = false,
  orderAtRegister = false,
  waitlist = null,
  receipts = false,
  loyalty = null,
  trackOrder = null,
  dietaryTags = null,
  identity = null,
  pickupOffer = null,
  canOfferCustomerSaldo = false,
}: {
  restaurant: Restaurant;
  table: RestaurantTable | null;
  categories: Category[];
  items: MenuItem[];
  extras: MenuItem[];
  extrasByProduct: Record<string, string[]>;
  combos?: Combo[];
  promos?: CartPromo[];
  ratings?: Record<string, { avg: number; count: number }>;
  /** No menu is serving at this hour. */
  closedNow?: boolean;
  /** Caja: the menu is to read, and the order is taken at the register. */
  orderAtRegister?: boolean;
  /** Waiting for a table: the menu is read, and ordering opens once seated. */
  waitlist?: { key: string | null } | null;
  /** A receipt can be emailed — false when no mail provider is configured. */
  receipts?: boolean;
  /** The visit card, when this restaurant offers one right now. */
  loyalty?: LoyaltyOfferInfo | null;
  /** The restaurant's dietary tags. Without them the built-ins are shown. */
  dietaryTags?: StoredDietaryTag[] | null;
  /** Who the diner is paying; shown on the menu, the cart and the bill. */
  identity?: PlaceIdentity | null;
  /**
   * An order to open the tracker on: the landing Stripe returns to, and any
   * shared /order/<id> link. The menu is rendered behind it.
   */
  trackOrder?: TrackedOrder | null;
  /** Order ahead, open right now: only the restaurant's general link passes it. */
  pickupOffer?: PickupOffer | null;
  /** A visit card's balance can pay here; decided on the server. */
  canOfferCustomerSaldo?: boolean;
}) {
  const t = useT();
  const membership = useTableMembership(restaurant.id, table?.id ?? null);
  const provisional = membership.state?.provisional === true;
  const canOrder = !table || membership.state?.status === "empty" || membership.state?.status === "approved";
  // The visit card at a table: a phone let in carries its sitting's pass; at
  // an empty table the page's own pass, so a party sitting down finds the card
  // before ordering. A phone waiting to be let in, or declined, is not offered it.
  const tableLoyalty = !table || !loyalty ? loyalty
    : membership.state?.status === "approved" && !provisional ? { ...loyalty, pass: membership.state.pass }
    : membership.state?.status === "empty" && loyalty.pass ? loyalty
    : null;
  const [orderNote, setOrderNote] = useState("");
  // Only ever filled from the general QR; the cart hides the field at a table.
  // Seeded from what they gave last time, so a second order does not mean
  // typing their name again — and so two orders at one counter are not under
  // two spellings of the same person.
  const [customerName, setCustomerName] = useState("");
  useEffect(() => {
    setCustomerName(prev => prev || recallDinerName(restaurant.id));
  }, [restaurant.id]);
  const [notice, setNotice] = useState<string | null>(null);
  // What the table still owes. Only meaningful at a table: a fast-food QR pays
  // as it orders, so there is never an open bill.
  const [billOpen, setBillOpen] = useState(false);
  const {
    bill,
    reload: reloadBill,
    reloadAfterOrder: reloadBillAfterOrder,
    staffBill,
    party,
    dividing,
    splitPoll,
  } = useTableBill(restaurant.id, table?.id ?? null, billOpen, membership.state);

  const cart = useCart(restaurant.id);
  // Back from Stripe with this order paid: what it paid for leaves the cart,
  // and anything added after stays (A4).
  const paidOrderId = trackOrder && (trackOrder.paid === true
    || (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("paid") === "1")) ? trackOrder.id : null;
  useEffect(() => {
    if (!paidOrderId) return;
    const lines = takePaidCardLines(restaurant.id, paidOrderId);
    if (lines) cart.removeOrdered(lines);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restaurant.id, paidOrderId]);
  // Which screen is showing — menu, dish, combo, a cart line, the cart.
  const screens = useOrderingScreens(cart, items, combos);
  const { screen, setScreen, openItem, openCombo, editLine } = screens;
  // Back from Stripe's cancel page with pickup chosen: the cart, as it was left.
  const pickup = usePickupMode(table ? null : pickupOffer, () => setScreen("cart"));

  // "Lo de siempre", as today's menu can make it.
  const { usual, forget: forgetUsualOrder } = useUsualOrder(
    restaurant.id,
    items,
    extras,
    extrasByProduct,
  );

  // What the cart comes to, sold-out lines left out.
  const totals = useCartTotals(cart, items, restaurant, promos);
  const { markSoldOut, orderableItems, pricing, tipPct, tipCustom, coupon, setCoupon } = totals;

  // The orders this phone can still watch, its sitting, and the tracker.
  const orders = useTrackedOrders(restaurant.id, table?.id ?? null, trackOrder);
  const { trackIds, sittingSessionId, setSittingSessionId, tracking, setTracking, closeTracker, finishTracking } = orders;
  useMenuFreshness(!tracking);
  useEffect(() => {
    // A phone can join without ordering. Keep its sitting when the last part
    // closes membership, or its receipt poll would stop just before the answer.
    if (membership.state?.status === "approved" && membership.state.sessionId) {
      setSittingSessionId(membership.state.sessionId);
    }
  }, [membership.state?.status, membership.state?.sessionId, setSittingSessionId]);

  // Already owing at another table? Ordering here would open a second bill
  // beside one nobody has settled.
  const owingElsewhere = useSitting(restaurant.id, table?.id ?? null);

  // "Want that by email?" — asked once, when the money is settled, whether
  // that happened by card or in cash at the table.
  const receiptSessionId = (membership.state?.status === "approved" ? membership.state.sessionId : null) ?? sittingSessionId;
  const {
    offering,
    paymentId: receiptPaymentId,
    dismiss: dismissReceipt,
    paidNow,
  } = useReceiptOffer(trackOrder?.id ?? null, bill, table && receiptSessionId ? {
    restaurantId: restaurant.id, tableId: table.id, sessionId: receiptSessionId, dividing,
  } : undefined);
  // "Ver ticket" on a paid order's tracker: the same receipt flow, on request.
  const [ticketFor, setTicketFor] = useState<string | null>(null);
  const receiptOrderIds = offering ?? (ticketFor ? [ticketFor] : null);
  const receiptOpen = Boolean(receiptOrderIds || receiptPaymentId);
  const closeReceipt = (): void => { if (!offering && ticketFor) setTicketFor(null); else dismissReceipt(); };

  // "Anything else?" — asked on the way to ordering, and asked once.
  const offered = useUpsell(screen === "cart", restaurant.id, cart.items, items, ratings);

  function pickSuggestion(item: MenuItem): void {
    // The ordinary dish screen, so options and notes are still asked for —
    // and adding it comes back here, to the order they were in the middle of.
    openItem(item, "cart");
  }

  const photoOf = useMemo(() => {
    const byId = new Map(items.map(i => [i.id, i.image_url]));
    return (itemId: string) => byId.get(itemId) ?? null;
  }, [items]);

  const { checkout, loading, frozen, discard } = useCheckout({
    restaurantId: restaurant.id,
    table,
    orderableItems,
    orderNote,
    customerName,
    pickup: pickup?.active ? { email: pickup.email, phone: pickup.phone } : null,
    tipPct,
    tipCustom,
    coupon,
    reviewedTotal: pricing.total,
    cart,
    dropCoupon: () => setCoupon(null),
    markSoldOut,
    notify: setNotice,
    onPlaced: (orderId, sessionId) => {
      setOrderNote("");
      setCoupon(null);
      totals.choosePct(0);
      totals.setTipCustom(null);
      if (sessionId) orders.setSittingSessionId(sessionId);
      orders.track(orderId);
      // Back to the menu, nothing in the way. The bill is a tap away on the
      // receipt button whenever they are ready — pushing it in their face
      // the moment they order interrupts a meal that has not started.
      setScreen("menu");
      reloadBillAfterOrder();
      membership.refresh();
    },
  });

  return (
    // The cart's remove asks before it deletes, and useConfirm needs its
    // provider above it — the dashboard has one per page, the customer app
    // is a single screen so it wraps the lot.
    <DietaryTagsProvider tags={dietaryTags}>
      <ConfirmProvider>
        <MenuScreen
          restaurant={restaurant}
          table={table}
          loyalty={tableLoyalty}
          identity={identity}
          trackIds={trackIds}
          categories={categories}
          items={items}
          combos={combos}
          promos={promos}
          ratings={ratings}
          closedNow={closedNow}
          orderAtRegister={orderAtRegister}
          waiting={Boolean(waitlist)}
          cartCount={cart.count}
          cartTotal={pricing.total}
          onSelectItem={item => openItem(item)}
          onAddCombo={openCombo}
          onOpenCart={() => setScreen("cart")}
          usual={usual}
          onAddUsual={() => {
            for (const line of usual) cart.addItem(line);
            setScreen("cart");
          }}
          onForgetUsual={forgetUsualOrder}
          onTrack={id => setTracking(id ?? trackIds[0] ?? null)}
          billDue={Boolean(table && bill && !bill.settled && !provisional)}
          // The visit card, offered once the money is settled — after the
          // receipt question, never on top of it, and not behind the tracker,
          // which offers it itself.
          notice={<>
            {frozen && <PendingAttempt message={t("pending.order")} />}
            {waitlist && <WaitlistNotice restaurantId={restaurant.id} joinKey={waitlist.key} />}
            {table && <TableJoinNotice restaurantId={restaurant.id} tableId={table.id} {...membership} />}
            {tableLoyalty && paidNow && !receiptOpen && !tracking ? <LoyaltyOffer offer={tableLoyalty} /> : null}
          </>}
          onOpenBill={() => {
            reloadBill();
            setBillOpen(true);
          }}
        />
        {(screen === "cart" || screen === "edit") && (
          <CartOverlay
            restaurant={restaurant}
            identity={identity}
            table={table}
            cart={cart}
            totals={totals}
            photoOf={photoOf}
            suggestions={offered}
            onPickSuggestion={pickSuggestion}
            orderNote={orderNote}
            onChangeNote={setOrderNote}
            customerName={customerName}
            onChangeName={setCustomerName}
            loading={loading}
            pendingOrder={frozen}
            onDiscardOrder={discard}
            orderAtRegister={orderAtRegister || Boolean(waitlist)}
            waiting={Boolean(waitlist)}
            onEditItem={editLine}
            admissionBlocked={!canOrder}
            cardOnly={provisional}
            payLaterNeedsStaff={Boolean(table) && membership.state?.status === "empty"}
            pickup={pickup}
            admissionNotice={(!canOrder || provisional) && table ? <TableJoinNotice restaurantId={restaurant.id} tableId={table.id} {...membership} /> : null}
            onCheckout={canOrder || frozen ? checkout : async () => { membership.refresh(); setNotice(t("apiErr.tableJoin")); }}
            onClose={() => setScreen("menu")}
          />
        )}
        {/* One at a time. Paying is answered first — it is what just happened,
          and two dialogs stacked would trap focus against each other and take
          two Escapes to leave. The tracker is underneath it either way. */}
        {tracking && !receiptOpen && (
          <TrackerOverlay
            key={tracking}
            orderId={tracking}
            initialOrder={trackOrder?.id === tracking ? trackOrder : null}
            onClose={closeTracker}
            onFinished={finishTracking}
            loyalty={tableLoyalty}
            onTicket={setTicketFor}
          />
        )}
        {table && bill && !bill.settled && !provisional && (
          <BillSheet
            open={billOpen && !receiptOpen}
            onClose={() => setBillOpen(false)}
            bill={bill}
            photoOf={photoOf}
            restaurant={restaurant}
            identity={identity}
            tableId={table.id}
            tableLabel={table.label}
            sessionId={membership.state?.status === "approved" ? membership.state.sessionId : sittingSessionId}
            staffBill={staffBill}
            party={party}
            dividing={dividing}
            splitPoll={splitPoll}
            canOfferSaldo={canOfferCustomerSaldo}
            onSaldoSettled={reloadBill}
          />
        )}
        <OwingElsewhereModal owing={owingElsewhere} currency={restaurant.currency} restaurantId={restaurant.id} />
        {receiptOpen && <ReceiptPrompt restaurantId={restaurant.id} key={receiptOrderIds?.join(",") ?? receiptPaymentId} orderIds={receiptOrderIds ?? undefined} paymentId={receiptOrderIds ? undefined : receiptPaymentId ?? undefined} email={receipts} open onClose={closeReceipt} />}
        <DishOverlays
          screens={screens}
          currency={restaurant.currency}
          promos={promos}
          cartItems={cart.items}
          items={items}
          extras={extras}
          extrasByProduct={extrasByProduct}
        />
        <NoticeModal notice={notice} onClose={() => setNotice(null)} />
      </ConfirmProvider>
    </DietaryTagsProvider>
  );
}
