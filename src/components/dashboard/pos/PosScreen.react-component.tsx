"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/context";
import { useLiveStock } from "@/hooks/useLiveStock";
import { useStaffLiveValue } from "@/hooks/useStaffLiveValue";
import ScanToCollect from "@/components/dashboard/ScanToCollect.react-component";
import SaldoSpendDialog from "@/components/dashboard/SaldoSpendDialog.react-component";
import AttachCard from "@/components/dashboard/loyalty/AttachCard.react-component";
import StampCard from "@/components/dashboard/loyalty/StampCard.react-component";
import PosCashDrawer from "./PosCashDrawer.react-component";
import { priceCart } from "@/lib/pricing";
import ItemDetailScreen from "@/components/customer/ItemDetailScreen.react-component";
import ComboDetailScreen from "@/components/customer/ComboDetailScreen.react-component";
import DetailOverlay from "@/components/customer/DetailOverlay.react-component";
import type { Combo } from "@/lib/promotions";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import type { CartItem } from "@/hooks/useCart";
import { DietaryTagsProvider } from "@/components/DietaryTagsContext.react-component";
import type { StoredDietaryTag } from "@/lib/dietary";
import type { Category, MenuItem, Order, OrderLineItem, Restaurant } from "@/lib/types";
import { MAX_TILL_LINES } from "@/lib/cart-limits";
import type { CartPromo } from "@/lib/pricing";
import { usePosCart } from "@/hooks/usePosCart";
import { usePosSaleDetails } from "@/hooks/usePosSaleDetails";
import { usePosCharge } from "@/hooks/usePosCharge";
import { posSections } from "@/lib/pos-sections";
import PosMenu from "./PosMenu.react-component";
import PosSalePanel from "./PosSalePanel.react-component";
import PosAsk from "./PosAsk.react-component";
import OfflineTillBanner from "./OfflineTillBanner.react-component";
import { useOfflineSales } from "@/hooks/useOfflineSales";
import PosTicketModal from "./PosTicketModal.react-component";
import PosPickup from "./PosPickup.react-component";
import PickupDesk from "@/components/dashboard/pickup/PickupDesk.react-component";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";
import { useToast } from "@/components/ui/Toast.react-component";
import { useCounterPickup } from "@/hooks/useCounterPickup";
import { inSale, quickLine } from "@/lib/pos-quick";
import { rebuildLine, type RememberedLine } from "@/lib/usual";
import { readLastSale } from "@/lib/pos-last-sale";

/**
 * The counter till.
 *
 * A cashier builds the order in front of whoever is buying, takes the money,
 * and only then does anything reach the server: one request that creates the
 * order already paid and already on the pass. Nothing is written while the
 * cart is being built, so an order abandoned half-rung leaves nothing behind
 * and holds no stock.
 *
 * The total shown here runs the same `priceCart` the server re-runs from the
 * database. Online it is a quote, never the charge — the amount taken is
 * whatever the server prices, and the two agreeing is the point of sharing the
 * function. Offline it is what was charged, and the server keeps it as such.
 */
export default function PosScreen({
  restaurant,
  categories,
  items,
  extras,
  extrasByProduct,
  promos,
  combos,
  closedNow,
  dietaryTags,
  canEmailReceipt,
  loyalty = false,
  canChargeAccount = false,
  canOfferSaldo = false,
  collectorContext = "",
  collector = "",
  canRecover = false,
  shiftOpen = false,
  shiftCurrency,
  shiftId,
  heldCashWaiting: initialHeldCashWaiting = 0,
  counterOrders = [],
  bestSellers = [],
}: {
  restaurant: Restaurant;
  categories: Category[];
  items: MenuItem[];
  extras: MenuItem[];
  extrasByProduct: Record<string, string[]>;
  promos: CartPromo[];
  /** Bundles, sold at the counter the same way a diner buys one. */
  combos: Combo[];
  closedNow: boolean;
  /** The restaurant's own allergen list, for the dish screen. */
  dietaryTags: StoredDietaryTag[];
  /** False when no mail provider is configured — then emailing is not offered. */
  canEmailReceipt: boolean;
  /** The restaurant takes visit-card stamps right now: plan and program both. */
  loyalty?: boolean;
  /** The plan carries customer accounts: a sale can go on one. */
  canChargeAccount?: boolean;
  canOfferSaldo?: boolean;
  collectorContext?: string;
  collector?: string;
  canRecover?: boolean;
  /** A shift is open at the cash drawer. */
  shiftOpen?: boolean;
  shiftCurrency?: string;
  shiftId?: string;
  /** Cash sales from any till, waiting for a manager's review: the drawer cannot close until then. */
  heldCashWaiting?: number;
  /** The counter's orders still with the kitchen, for the pickup strip. */
  counterOrders?: Order[];
  /** The ids of the dishes that sell most, most first. */
  bestSellers?: string[];
}) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();

  const cart = usePosCart(restaurant.id, true, MAX_TILL_LINES);
  /** A line into the sale, or the reason it does not fit (bl39 #4). */
  function addLine(line: OrderLineItem, one = false): boolean {
    const fits = one ? cart.addOne(line) : cart.add(line);
    if (!fits) toast(t("pos.tooManyLines", { n: MAX_TILL_LINES }), "error");
    return fits;
  }
  const { lines } = cart;
  const details = usePosSaleDetails();
  const [attachingCard, setAttachingCard] = useState(false);
  const [editing, setEditing] = useState<{ line: CartItem; item: MenuItem } | null>(null);
  const [openItem, setOpenItem] = useState<MenuItem | null>(null);
  const [openCombo, setOpenCombo] = useState<Combo | null>(null);
  const [search, setSearch] = useState("");
  const [saldoOpen, setSaldoOpen] = useState(false);
  const [saldoPosRef, setSaldoPosRef] = useState("");
  const { tipPct, tipCustom } = details;
  // Two tills sell at once; the counts on the tiles follow the kitchen.
  const liveRefresh = useLiveStock(restaurant.id, Boolean(editing || openItem || openCombo));
  const offline = useOfflineSales(restaurant.id, false, liveRefresh);
  const heldCashWaiting = useStaffLiveValue("/api/cash-shift", restaurant.id, initialHeldCashWaiting, shiftOpen);

  /** The same arithmetic the server will redo from the database. */
  const pricing = useMemo(
    () =>
      priceCart({
        items: lines,
        servicePct: restaurant.service_pct,
        serviceEnabled: restaurant.service_enabled,
        tipPct: tipCustom === null ? tipPct : 0,
        tipAmount: tipCustom ?? undefined,
        coupon: null,
        promos,
      }),
    [
      lines,
      promos,
      restaurant.service_pct,
      restaurant.service_enabled,
      tipPct,
      tipCustom,
    ],
  );
  const { charge, chargeSaldo, busy, pending, setPending, ticket, setTicket, accountRetry, discardAccount } = usePosCharge({
    restaurant,
    collectorContext,
    collector,
    cashShiftId: shiftOpen ? shiftId : undefined,
    cart,
    details,
    canEmailReceipt,
    pricing,
    offline,
    liveRefresh,
  });
  /**
   * The till is not to be typed into.
   *
   * While the sale is in flight, an account sale is unanswered, or the ticket is still up: `busy` goes
   * false the instant the route answers, and a dish tapped into that gap lands
   * in a sale the cashier believes they have already rung up.
   */
  const sending = busy || ticket !== null || accountRetry !== null;

  // Whether this sale is finished the moment it is charged: everything in it
  // comes off a shelf, so it goes in the customer's hand rather than to a
  // cook. Worked out here from the menu the till was given, and decided again
  // on the server from the DB — the screen only needs it to word a button.
  const skipsKitchen = useMemo(() => {
    const byId = new Map(items.map(i => [i.id, i]));
    const flag = (id: string) => byId.get(id)?.skips_kitchen ?? false;
    return (line: CartItem) =>
      line.components?.length
        ? line.components.every(c => flag(c.itemId))
        : flag(line.itemId);
  }, [items]);
  const allHandedOver = lines.length > 0 && lines.every(skipsKitchen);

  const sections = posSections(categories, items, search);
  const pickup = useCounterPickup(restaurant.id, counterOrders);
  const held = useMemo(() => inSale(lines), [lines]);
  const topItems = useMemo(
    () => bestSellers.map(id => items.find(i => i.id === id)).filter((i): i is MenuItem => Boolean(i)),
    [bestSellers, items],
  );

  // The sale this till rang last, to ring again. Read after mounting (it is
  // this device's), and again each time a sale is rung.
  // The paid sale "Sellar tarjeta" stamps against: the last one this till
  // charged, until it stamps a card (review 2026-11-25).
  const [stampSale, setStampSale] = useState<string | null>(null);
  useEffect(() => {
    if (ticket?.orderId) setStampSale(ticket.orderId);
  }, [ticket]);
  const [lastSale, setLastSale] = useState<RememberedLine[]>([]);
  useEffect(() => setLastSale(readLastSale(restaurant.id)), [restaurant.id, ticket]);

  /** One tap: in at once when there is nothing to choose, else its screen. */
  function tap(dish: MenuItem): void {
    const line = quickLine(dish, extrasFor(dish).length);
    if (line) addLine(line, true);
    else setOpenItem(dish);
  }

  /** The last sale again, at today's prices; what can no longer be made is left out. */
  function repeat(): void {
    const itemById = new Map(items.map(i => [i.id, i]));
    const extraById = new Map(extras.map(e => [e.id, e]));
    const rebuilt = lastSale
      .map(l => rebuildLine(l, itemById, extraById, extrasByProduct))
      .filter((l): l is NonNullable<typeof l> => l !== null);
    rebuilt.every(line => addLine(line));
    const dropped = lastSale.length - rebuilt.length;
    if (dropped > 0) toast(t("pos.repeatDropped", { n: dropped }), "error");
  }

  /** Extras this dish offers, resolved from the ids the menu stores. */
  function extrasFor(item: MenuItem): MenuItem[] {
    return (extrasByProduct[item.id] ?? [])
      .map(id => extras.find(e => e.id === id))
      .filter((e): e is MenuItem => Boolean(e?.available));
  }

  function closeDish(): void {
    setOpenItem(null);
    setEditing(null);
  }

  function editLine(line: CartItem): void {
    const item = items.find(i => i.id === line.itemId);
    if (item) setEditing({ line, item });
  }

  const draftItem = editing?.item ?? openItem;
  const latestDish = draftItem && items.find(item => item.id === draftItem.id);
  const dish = latestDish ?? draftItem;
  const unavailable = Boolean(draftItem && (!latestDish || !latestDish.available));

  return (
    <ConfirmProvider>
      <div className="tt-dash">
        <div className="container">
          <header className="tt-dash-head">
            <h1 className="tt-serif tt-m-0">
              {t("pos.title")}
            </h1>
            {/* The queue, not the till's own sale.
                Somebody who ordered from their phone arrives holding a code that
                says "the counter scans this and charges it". Until now the
                cashier had to leave the till, open Cuentas abiertas and find
                them — with a person waiting. The camera is here too now; the
                list over there is untouched and still works.

                It collects nowhere near here: the code names a bill, and the
                bill is settled on the screen that settles bills. One way for
                money to be taken, not two that have to agree. */}
            <div className="tt-pos-head-actions">
              <ScanToCollect
                onFound={id => router.push(`/dashboard/bills?order=${id}`)}
              />
              {loyalty && <StampCard saleId={stampSale} canOverride={canRecover} onSaleUsed={() => setStampSale(null)} />}
              <PosCashDrawer shiftId={shiftId} shiftOpen={shiftOpen} shiftCurrency={shiftCurrency} currency={restaurant.currency} heldSales={offline.held.length} heldCash={heldCashWaiting} onRefresh={liveRefresh.refresh} />
            </div>
          </header>

          <OfflineTillBanner canRecover={canRecover} online={offline.online} held={offline.held} onRetry={() => void offline.flush()} />

          {closedNow && <p className="tt-offline-banner">{t("pos.closedNow")}</p>}

          <PosPickup ready={pickup.ready} onHandOver={p => void pickup.handOver(p)} />
          <PickupDesk restaurantId={restaurant.id} timeZone={restaurant.timezone ?? DEFAULT_TIME_ZONE} canDecideNoShow={canRecover} />

          <div className="tt-pos">
            <PosMenu
              sections={sections}
              combos={combos}
              search={search}
              onSearch={setSearch}
              sending={sending}
              currency={restaurant.currency}
              onOpenItem={tap}
              bestSellers={topItems}
              inSale={held}
              onOpenCombo={setOpenCombo}
            />
            <PosSalePanel
              loyaltyCard={loyalty && <AttachCard active={loyalty} target={{ preview: true }} disabled={sending || !offline.online}
                selection={details.loyaltyCard} onSelection={details.setLoyaltyCard} onBusy={setAttachingCard} />}
              lines={lines}
              items={items}
              currency={restaurant.currency}
              total={pricing.total}
              accountAmount={Math.round((pricing.total - pricing.tip) * 100) / 100}
              locked={busy || attachingCard || (!accountRetry && (closedNow || lines.length === 0))}
              accountRetry={accountRetry}
              onDiscardAccount={discardAccount}
              onRetryAccount={() => void charge("account")}
              canChargeAccount={canChargeAccount}
              onChangeQty={cart.changeQty}
              onEdit={editLine}
              onCharge={setPending}
              canOfferSaldo={canOfferSaldo && offline.online && restaurant.currency === "MXN"}
              onSaldo={() => { setSaldoPosRef(crypto.randomUUID()); setSaldoOpen(true); }}
              onChargeAccount={account => charge("account", account)}
              onRepeat={lines.length === 0 && lastSale.length > 0 ? repeat : undefined}
            />
          </div>
        </div>

        {pending && !accountRetry && (
          <PosAsk
            details={details}
            method={pending}
            total={pricing.total}
            subtotal={pricing.subtotal}
            currency={restaurant.currency}
            canEmailReceipt={canEmailReceipt}
            busy={busy || attachingCard}
            allHandedOver={allHandedOver}
            onClose={() => setPending(null)}
            onSend={() => void charge(pending)}
          />
        )}

        {openCombo && (
          <DetailOverlay label={openCombo.name} onClose={() => setOpenCombo(null)}>
            <DietaryTagsProvider tags={dietaryTags}>
              <ComboDetailScreen
                combo={openCombo}
                currency={restaurant.currency}
                itemsById={new Map(items.map(i => [i.id, i]))}
                extrasById={new Map(extras.map(e => [e.id, e]))}
                extrasByProduct={extrasByProduct}
                onBack={() => setOpenCombo(null)}
                onAdd={line => {
                  if (!sending) addLine(line);
                  setOpenCombo(null);
                }}
              />
            </DietaryTagsProvider>
          </DetailOverlay>
        )}

        <PosTicketModal
          ticket={ticket}
          currency={restaurant.currency}
          title={restaurant.name}
          onClose={() => setTicket(null)}
        />
        <SaldoSpendDialog till open={saldoOpen} onClose={() => setSaldoOpen(false)} currency={restaurant.currency}
          scope={{ maxCents: Math.round(pricing.total * 100), posRef: saldoPosRef, items: lines,
            tipPct: tipCustom === null ? tipPct : undefined, tipAmount: tipCustom ?? undefined }}
          settle={(quoteId, tender, resent) => chargeSaldo(quoteId, saldoPosRef, tender, resent)}
          onPaid={() => setSaldoOpen(false)} onReleased={() => cart.holdSaldo(null)} />

        {/* The diner's own dish screen, in the diner's own panel: the modifiers,
            the extras, THIS item's special request, the quantity and the live
            price. A cashier is taking the same order over a counter, and asking
            it a second way is how one dish ends up with "less onion" and another
            in the same sale has nowhere to say "extra onion". */}
        {dish && (
          <DetailOverlay label={dish.name} onClose={closeDish}>
            <DietaryTagsProvider tags={dietaryTags}>
              <ItemDetailScreen
                item={dish}
                extras={extrasFor(dish)}
                currency={restaurant.currency}
                initialLine={editing?.line}
                unavailableMessage={unavailable ? t("pos.itemNoLongerForSale") : undefined}
                onBack={closeDish}
                onAdd={line => {
                  if (editing) {
                    if (!sending) cart.replace(editing.line.cartId, line);
                    setEditing(null);
                  } else {
                    if (!sending) addLine(line);
                    setOpenItem(null);
                  }
                }}
                promos={promos}
                cartLines={editing ? lines.filter(l => l.cartId !== editing.line.cartId) : lines}
              />
            </DietaryTagsProvider>
          </DetailOverlay>
        )}
      </div>
    </ConfirmProvider>
  );
}
