"use client";

import DeviceBillCard from "./DeviceBillCard.react-component";
import { useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { canPayMineOnly, ordersToPay, tableBill, type TableBill } from "@/lib/table-bill";
import { dinerCurrency } from "@/lib/diner-currency";
import type { AppliedCoupon } from "@/lib/pricing";
import BillTotals from "./BillTotals.react-component";
import BillExtras from "./BillExtras.react-component";
import BillScopeChips from "./BillScopeChips.react-component";
import BillSection from "./BillSection.react-component";
import BillActions from "./BillActions.react-component";
import type { Restaurant } from "@/lib/types";
import { billAmounts } from "@/lib/bill-amounts";
import { billActions, billHintKey } from "@/lib/payment-options";
import SplitBillCard from "@/components/customer/SplitBillCard.react-component";
import PlaceIdentity from "./PlaceIdentity.react-component";
import CustomerSaldoPay from "./CustomerSaldoPay.react-component";
import type { PlaceIdentity as Identity } from "@/lib/place-identity";
import { useSplit } from "@/hooks/useSplit";
import { useBillPayment } from "@/hooks/useBillPayment";
import type { DinerSplitPoll } from "@/lib/diner-split-read";

interface BillSheetProps {
  open: boolean;
  /** Who the diner is paying. */
  identity?: Identity | null;
  onClose: () => void;
  bill: TableBill;
  restaurant: Restaurant;
  tableId: string;
  tableLabel: string;
  /** The dish's photo, looked up from the live menu — null falls back to emoji. */
  photoOf: (itemId: string) => string | null;
  /** The sitting this phone is bound to; without one there is no table to
   *  divide a bill with. */
  sessionId?: string | null;
  splitPoll?: DinerSplitPoll;
  /**
   * A waiter opened this bill and is settling it in person.
   *
   * The diners can watch what has been ordered and add to it; the money goes
   * to the person standing in front of them. Whole-bill card checkout stays
   * hidden; model-2 payments use the same parts as the waiter, so both see what
   * has already been paid and neither can collect a part twice.
   */
  staffBill?: boolean;
  /**
   * How many devices have ordered on this table.
   *
   * Only the legacy model-1 flow uses this ceiling. New splits count people,
   * and one phone may pay several parts.
   */
  party?: number;
  /**
   * The table has frozen a split, as the server sees it.
   *
   * Read from /api/bill rather than from the split hook, because that one
   * answers about a SITTING and a phone only knows its sitting if it ordered
   * from this device. One that scanned and did not order saw no split at all,
   * and was offered the whole bill — which the route refused.
   */
  dividing?: boolean;
  /** The server's answer: this restaurant's visit cards can pay this bill. */
  canOfferSaldo?: boolean;
  /** Saldo paid or was refused: read the bill again. */
  onSaldoSettled?: () => void;
}

/**
 * The bill, laid out as the checkout the diner already knows.
 *
 * Paying for food already eaten is the same act as paying for food about to be
 * cooked, so it is the same screen: the dishes, a tip, the totals card, then
 * the button. The only differences are that the lines cannot be edited — the
 * kitchen has already made them — and that the table's own share is separated
 * from everybody else's.
 *
 * A coupon applies to the share being paid, not to the table — so two people
 * splitting a bill can each use their own code on their own food. Orders that
 * were already discounted when they were placed can't take a second one; the
 * server refuses that, and the box is hidden here so nobody tries.
 */
export default function BillSheet({
  open,
  onClose,
  bill: allBill,
  restaurant,
  identity,
  sessionId = null,
  splitPoll,
  tableId,
  tableLabel,
  photoOf,
  staffBill = false,
  party = 0,
  dividing = false,
  canOfferSaldo = false,
  onSaldoSettled = () => undefined,
}: BillSheetProps) {
  const t = useT();
  const [attachingCard, setAttachingCard] = useState(false);
  const [chosenCurrency, setChosenCurrency] = useState<string | null>(null);
  const allOrders = [...allBill.mine.orders, ...allBill.others.orders, ...allBill.paid.orders];
  const currencies = [...new Set([...allBill.mine.orders, ...allBill.others.orders].map(o => o.currency))];
  const paidCurrencies = [...new Set(allBill.paid.orders.map(o => o.currency))];
  const currency = chosenCurrency && currencies.includes(chosenCurrency) ? chosenCurrency : currencies[0] ?? restaurant.currency;
  const bill = tableBill(allOrders.filter(o => o.currency === currency), allBill.mine.orders.map(o => o.id));
  const mixed = currencies.length > 1;
  const [scope, setScope] = useState<"all" | "mine">("all");
  const { busy, called, payShare, paySlots, payOnline, payAtTable } = useBillPayment(
    restaurant.id,
    tableId,
    sessionId,
    bill.mine.orders.map(order => order.id),
  );

  // Only while the sheet is open, and only while dividing it leads anywhere:
  // a bill nobody is looking at does not need asking about every five
  // seconds. Existing parts stay visible even if the owner turns splitting
  // off; hiding them would offer the whole bill over money already paid.
  const {
    split,
    ready: splitReady,
    diner,
    busy: splitBusy,
    error: splitError,
    disabled: splitTurnedOff,
    propose,
    join,
    resize,
    refresh: refreshSplit,
    cancel: cancelSplit,
  } = useSplit(
    restaurant.id,
    tableId,
    sessionId,
    open && Boolean(sessionId),
    bill.mine.orders.filter(o => !o.paid).map(o => o.id),
    { expectedCents: Math.round(bill.total * 100), currency },
    splitPoll,
  );

  // What this bill can actually be settled with. Every route that charges a
  // card refuses without a connected Stripe account, so a screen that offers
  // one is a screen promising a refusal — which is what Mesa 10 got, dressed
  // up as a network error.
  const pay = {
    cardsEnabled: Boolean(restaurant.cards_enabled),
    staffBill,
    // The menu's flag is read once; a refusal since then says the owner
    // turned splitting off while this sheet was open (audit of #648).
    splitAllowed: restaurant.split_enabled !== false && !splitTurnedOff,
  };
  const can = billActions(pay);
  const noCard = billHintKey(pay);

  // Once it has frozen, the split card is how this table pays. Everything that
  // settles the WHOLE bill is put away — whether or not this phone took a
  // share. A phone that ordered and never joined still had the button: three
  // ordered, two of them halved it, and the third could pay for the lot while
  // the two halves were being collected. One dinner, charged twice.
  const splitLocked = dividing || split?.status === "locked" || split?.modelVersion === 2;
  const checkingSplit = Boolean(sessionId) && !splitReady;
  /**
   * Is calling somebody over the only thing left on this screen?
   *
   * Either because the restaurant takes no cards, or because a waiter opened
   * the bill, or because the table has frozen a split and pays through the
   * shares. In all three the waiter button stands alone, so it is the primary
   * one — and it is ALWAYS here. Gated behind the split it left a phone with
   * no share looking at a bill and no way to do anything about it, not even
   * ask for help, which is worse than the button it was hiding.
   */
  const alone = Boolean(noCard) || splitLocked || checkingSplit;

  const [tipPct, setTipPct] = useState(0);
  const [tipCustom, setTipCustom] = useState<number | null>(null);
  const [coupon, setCoupon] = useState<AppliedCoupon | null>(null);
  const [saldoOpen, setSaldoOpen] = useState(false);
  const [saldoUnknown, setSaldoUnknown] = useState(false);

  const orders = ordersToPay(bill, scope);
  // A coupon is offered only when none of the orders being settled already
  // carries one — that discount is inside their totals, and a second would take
  // the same money off twice.
  const alreadyDiscounted = orders.some(o => o.coupon_code || Number(o.collected) > 0);

  // What the chosen scope comes to, line by line.
  const amounts = billAmounts(bill, scope, coupon, tipPct, tipCustom);
  // A balance pays food, never a tip: one chosen here or one already on these orders.
  const hasTip = Boolean(tipPct || tipCustom) || orders.some(o => Number(o.tip) > 0);
  const saldoHere = canOfferSaldo && currency === "MXN" && orders.length > 0;
  const canPaySaldo = saldoHere && !hasTip && !coupon && !split && !dividing && !checkingSplit && !staffBill;
  const payWithCard = () => payOnline({ orderIds: orders.map(o => o.id), couponCode: coupon?.code, tipPct, tipCustom });
  const myUnpaid = bill.mine.orders.filter(o => !o.paid).map(o => o.id);

  // Switching what you're paying for changes the amount the coupon was checked
  // against, so the code is re-entered rather than silently re-priced.
  function changeScope(next: "all" | "mine"): void {
    setScope(next);
    setCoupon(null);
  }

  return (
    <>
    <Modal open={open && !saldoOpen} onClose={onClose} maxWidth={460} label={t("bill.open")}>
      {splitError && <p className="tt-field-error" role="alert">{splitError}</p>}
      <h3 className="tt-serif tt-mt-0 tt-mb-3">
        {t("bill.title", { label: tableLabel })}
      </h3>

      {mixed && <div role="group" aria-label={t("settle.currency")}>
        <p className="tt-muted">{t("settle.mixed")}</p>
        {currencies.map(c => <button key={c} type="button" className="tt-tip-chip" onClick={() => { setChosenCurrency(c); setScope("all"); setCoupon(null); setTipCustom(null); setTipPct(0); }}>
          {formatMoney(tableBill(allOrders.filter(o => o.currency === c), []).total, c)}
        </button>)}
      </div>}

      {bill.settled ? (
        <p className="tt-muted">{t("bill.empty")}</p>
      ) : (
        <>
          <BillSection
            heading={t("bill.yours")}
            side={bill.mine}
            currency={currency}
            photoOf={photoOf}
          />
          <BillSection
            heading={t("bill.othersAtTable")}
            side={bill.others}
            currency={currency}
            photoOf={photoOf}
          />
          {/* What is already paid stays visible and out of the total: whoever
              paid for their dish by card needs to see it, and the rest of the
              table needs to understand why they are not being charged for it. */}
          {paidCurrencies.map(c => {
            const paid = tableBill(allBill.paid.orders.filter(o => o.currency === c), []).paid;
            return <BillSection key={c} heading={t("bill.alreadyPaid", { amount: formatMoney(paid.total,c) })}
              side={paid} currency={c} photoOf={photoOf} settled collapsible />;
          })}

          {open && sessionId && <DeviceBillCard restaurantId={restaurant.id} tableId={tableId} sessionId={sessionId} disabled={busy || splitBusy} onBusy={setAttachingCard} />}

          {coupon && <p className="tt-muted">{t(split ? "slots.couponNotIncluded" : "slots.couponFirst")}</p>}

          {/* Dividing it evenly is a decision about the whole bill, so it is
              asked before the smaller question of whose dishes to pay for.
              Every part exists at once, even without a card account. The
              waiter and the phones choose from the same list, so cash and
              cards cannot both pay the same food. */}
          {(split?.modelVersion === 2 || (split && !staffBill) || (!split && !coupon && can.split && sessionId && splitReady && !mixed)) && (
            <SplitBillCard
              split={split}
              diner={diner}
              tipPct={tipPct}
              busy={!splitReady || splitBusy || busy || attachingCard}
              currency={dinerCurrency(ordersToPay(bill, "all")) ?? currency}
              outstanding={tableBill(allOrders.filter(o => o.currency === (split?.currency ?? currency)), []).total}
              party={party}
              cardsEnabled={Boolean(restaurant.cards_enabled)}
              propose={propose}
              join={join}
              resize={resize}
              cancel={cancelSplit}
              onPay={(slots, tipCents, slotTipPct, legacyTipAmount) =>
                split?.modelVersion === 2 && slots && split.revision
                  ? paySlots({ splitId: split.id, revision: split.revision, slots, tipCents, tipPct: slotTipPct,
                    expectedCents: (split.slots ?? []).filter(s => slots.includes(s.shareNo)).reduce((sum, s) => sum + s.amountCents, 0) }).then(() => refreshSplit())
                  : split?.mine
                  ? payShare({ splitId: split.id, diner, ownOrderIds: myUnpaid, tipPct, tipAmount: legacyTipAmount })
                  : Promise.resolve()
              }
            />
          )}

          {/* Paying for the table or only for yourself changes what the totals
              below are counting, so it sits above them. */}
          {!split && canPayMineOnly(bill) && (
            <BillScopeChips scope={scope} onChange={changeScope} />
          )}

          {/* Everything below settles the WHOLE bill, which is not what this
              phone owes any more once the table has divided it. Two ways to
              pay, disagreeing about the amount, is how somebody pays twice. */}
          {!splitLocked && !checkingSplit && can.extras && (
            <BillExtras
              restaurantId={restaurant.id}
              currency={currency}
              couponOffered={!alreadyDiscounted && Boolean(restaurant.coupons_enabled)}
              food={Math.max(0, amounts.dishes)}
              coupon={coupon}
              onCoupon={setCoupon}
              tipPct={tipPct}
              tipCustom={tipCustom}
              maxTip={amounts.base}
              tipBase={amounts.tipBase}
              onTipPct={pct => {
                setTipPct(pct);
                setTipCustom(null);
              }}
              onTipCustom={setTipCustom}
            />
          )}

          {/* Calling somebody over always works, so the button at the bottom is
              always offered. What is gated is the rest: a frozen split settles
              through the shares, and a total with a card button under it is a
              second way to pay the same food. */}
          {!splitLocked && !checkingSplit && (
            <BillTotals amounts={amounts} restaurant={{ ...restaurant, currency }} tipPct={tipPct} tipCustom={tipCustom} />
          )}

          <BillActions
            called={called}
            busy={busy || attachingCard}
            saldoUnknown={saldoUnknown}
            onPaySaldo={saldoUnknown || canPaySaldo ? () => setSaldoOpen(true) : undefined}
            alone={alone}
            reasonKey={checkingSplit ? "slots.checking" : splitLocked ? "bill.dividing" : noCard}
            onPayOnline={payWithCard}
            onPayAtTable={payAtTable}
          />
          {saldoUnknown && <p className="tt-muted" role="status">{t("customerSaldo.unknown")}</p>}
          {saldoHere && hasTip && !saldoUnknown && !alone && <p className="tt-muted">{t("customerSaldo.tip")}</p>}
          <PlaceIdentity identity={identity} />
        </>
      )}
    </Modal>
    {/* Beside the bill, not inside it: the bill's window closes while this one
        is open, and everything in it goes away. */}
    {canOfferSaldo && (
      <CustomerSaldoPay
        open={open && saldoOpen}
        onClose={() => setSaldoOpen(false)}
        restaurantId={restaurant.id}
        tableId={tableId}
        sessionId={sessionId}
        currency={currency}
        orderIds={orders.map(o => o.id)}
        amountCents={Math.round(amounts.total * 100)}
        owedIds={[...allBill.mine.orders, ...allBill.others.orders].map(o => o.id)}
        onSettled={onSaldoSettled}
        onUnknownChange={setSaldoUnknown}
        onPayCard={payWithCard}
        onPayAtTable={payAtTable}
      />
    )}
    </>
  );
}
