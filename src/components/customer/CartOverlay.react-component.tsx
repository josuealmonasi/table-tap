"use client";

import type { ComponentProps } from "react";
import type { Restaurant, RestaurantTable } from "@/lib/types";
import type { useCart } from "@/hooks/useCart";
import type { useCartTotals } from "@/hooks/useCartTotals";
import DetailOverlay from "./DetailOverlay.react-component";
import PendingOrder from "@/components/ui/PendingOrder.react-component";
import type { PendingCheckout } from "@/hooks/useCheckout";
import { useT } from "@/lib/i18n/context";
import CartScreen from "./CartScreen.react-component";

type CartScreenProps = ComponentProps<typeof CartScreen>;

import type { PlaceIdentity as Identity } from "@/lib/place-identity";

interface CartOverlayProps
  extends Pick<
    CartScreenProps,
    | "photoOf"
    | "suggestions"
    | "onPickSuggestion"
    | "orderNote"
    | "onChangeNote"
    | "customerName"
    | "onChangeName"
    | "loading"
    | "orderAtRegister"
    | "waiting"
    | "onEditItem"
    | "onCheckout"
    | "payLaterNeedsStaff"
    | "pickup"
  > {
  /** Admission blocks a new order, never an existing bill. */
  pendingOrder?: PendingCheckout | null;
  onDiscardOrder?: () => void;
  admissionBlocked?: boolean;
  cardOnly?: boolean;
  admissionNotice?: React.ReactNode;
  restaurant: Restaurant;
  identity?: Identity | null;
  table: RestaurantTable | null;
  cart: ReturnType<typeof useCart>;
  totals: ReturnType<typeof useCartTotals>;
  /** Back to the menu: closing the cart and "add more" go to the same place. */
  onClose: () => void;
}

/**
 * The cart, layered over the menu rather than replacing it — the same
 * treatment the dish detail already gets. On a phone the overlay is opaque
 * and full-bleed, so nothing changes; on a wide screen a checkout form
 * stretched across an empty page was both harder to read and a longer trip
 * back to the food.
 */
export default function CartOverlay({
  restaurant,
  identity,
  table,
  cart,
  totals,
  onClose,
  admissionBlocked = false,
  cardOnly = false,
  pendingOrder,
  onDiscardOrder,
  admissionNotice,
  ...rest
}: CartOverlayProps) {
  const t = useT();
  if (pendingOrder) return (
    <DetailOverlay wide label={t("cart.title")} onClose={onClose}>
      <div className="tt-p-4">
        <PendingOrder currency={restaurant.currency} order={pendingOrder} message={t("pending.order")} busy={rest.loading} onSend={() => rest.onCheckout(true)} onDiscard={onDiscardOrder}>
          <p>{t("pending.moreFood")}</p>
        </PendingOrder>
        <button type="button" className="tt-btn tt-btn-ghost" onClick={onClose}>{t("cart.addMore")}</button>
      </div>
    </DetailOverlay>
  );
  const { pricing, soldOut, orderableItems, tipPct, tipCustom, coupon, setCoupon } = totals;
  return (
    <DetailOverlay wide label={t("cart.title")} onClose={onClose}>
      {/* Padded like the rest of the dialog: bare, the notice and the waiter
          code field ran edge to edge above the cart's own header. */}
      {admissionNotice && <div className="tt-p-4">{admissionNotice}</div>}
      <CartScreen
        {...rest}
        restaurant={restaurant}
        identity={identity}
        table={table}
        items={cart.items}
        soldOut={soldOut}
        subtotal={pricing.subtotal}
        grossSubtotal={pricing.grossSubtotal}
        discount={pricing.discount}
        serviceFee={pricing.serviceFee}
        tip={pricing.tip}
        tipPct={tipPct}
        tipCustom={tipCustom}
        total={pricing.total}
        coupon={coupon}
        onApplyCoupon={setCoupon}
        onRemoveCoupon={() => setCoupon(null)}
        hints={pricing.hints}
        promoSavings={pricing.promoSavings}
        canCheckout={
          !admissionBlocked && orderableItems.length > 0 && restaurant.accepting_orders && !rest.orderAtRegister
        }
        onChangeTip={totals.choosePct}
        onCustomTip={totals.setTipCustom}
        onRemoveItem={cart.removeItem}
        onChangeQty={cart.setQty}
        onAddMore={onClose}
        // One switch for both: at a table the bill stays open, on the
        // general QR the till holds the order. The cart has the table, so
        // it is the one that turns this into the right offer.
        deferredAllowed={!cardOnly && Boolean(restaurant.allow_pay_later)}
        cardsEnabled={Boolean(restaurant.cards_enabled)}
      />
    </DetailOverlay>
  );
}
