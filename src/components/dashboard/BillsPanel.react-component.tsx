"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { balancesLabel, currencyBalances } from "@/lib/currency-balances";
import { remainingBill, matchesBill, billsWithOrders, type OpenBill } from "@/lib/open-bills";
import { usePaymentCodeOrders } from "@/hooks/usePaymentCodeOrders";
import BillDiscountDialog from "./BillDiscountDialog.react-component";
import SettleTableDialog from "./SettleTableDialog.react-component";
import { SearchIcon } from "@/components/ui/icons.react-component";
import ScanToCollect from "./ScanToCollect.react-component";
import OpenBillRow from "./OpenBillRow.react-component";
import BillApprovals, {
  type DiscountRequest,
  type WriteOffRequest,
} from "./BillApprovals.react-component";
import StampCard from "./loyalty/StampCard.react-component";
import { useLiveOrders } from "@/hooks/useLiveOrders";
import { SEP } from "@/lib/separator";
import { createClient } from "@/lib/supabase/client";
import OrderDetailDialog from "./OrderDetailDialog.react-component";
import AmbiguousCodeNotice from "./AmbiguousCodeNotice.react-component";
import { ambiguousCodes, idMatchesCode, orderCode } from "@/lib/order-code";
import type { BoardOrder } from "@/lib/kitchen-ticket";

/** A scanned sale with no open bill because it is done with, not because it is missing. */
function isClosedSale(order: BoardOrder): boolean {
  const o = order as BoardOrder & { paid?: boolean; written_off?: boolean };
  // Not "completed": a served sale charged to a customer account is completed
  // and still owed, just not on this list.
  return o.status === "cancelled" || Boolean(o.paid) || Boolean(o.written_off);
}

/** What an empty list says, so a payment code that matched a closed sale doesn't read as "nothing owed". */
function emptyKey(byPayment: ReturnType<typeof usePaymentCodeOrders>): string {
  if (!byPayment || byPayment.loading) return "dash.billsEmpty";
  if (byPayment.failed) return "done.networkError";
  return byPayment.orderIds.length ? "dash.billsPaymentClosed" : "dash.billsPaymentNone";
}

/**
 * Open bills, searchable, with the promotion a manager may apply to one.
 *
 * Built like the rest of the dashboard's lists: a section per group of rows,
 * each row a line of the same height with its identity on the left and its
 * money on the right. A manager reads down the right edge to find the table
 * they were told about, so the amounts have to line up.
 */
export default function BillsPanel({
  bills,
  requests,
  writeOffs,
  currency,
  canApprove,
  restaurantId,
  restaurantName = "",
  canSettle,
  canCollectInParts,
  canDiscount,
  canChargeAccount,
  canOfferSaldo,
  askedToPay,
  loyalty = false,
  children,
}: {
  bills: OpenBill[];
  requests: DiscountRequest[];
  writeOffs: WriteOffRequest[];
  currency: string;
  canApprove: boolean;
  restaurantId: string;
  /** Named when a scanned code is not one of this restaurant's sales. */
  restaurantName?: string;
  /** Front of house can take the money; the kitchen cannot. */
  canSettle: boolean;
  /** The plan carries waiter service — without it /api/table-payment/part
   *  answers 403 and the calculator is a door into a refusal. */
  canCollectInParts: boolean;
  /** The plan carries staff discounts — without it /api/bill/discount
   *  answers 403, however willingly the picker fills itself. */
  canDiscount: boolean;
  /** The plan carries customer accounts: a bill can go on one. */
  canChargeAccount: boolean;
  canOfferSaldo?: boolean;
  /** Tables that asked for the bill and are waiting for somebody to come. */
  askedToPay: string[];
  /** The restaurant takes visit-card stamps right now: plan and program both. */
  loyalty?: boolean;
  /** The activity log, for whoever may see it. */
  children?: React.ReactNode;
}) {
  const t = useT();
  const toast = useToast();

  // Another waiter collects on a table and this list finds out by itself.
  const { refresh, refreshing } = useLiveOrders(restaurantId);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<OpenBill | null>(null);
  // The table being collected on, if any.
  const [settling, setSettling] = useState<OpenBill | null>(null);
  const [refreshingBills, setRefreshingBills] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!refreshing) setRefreshingBills(new Set());
  }, [refreshing]);

  // Arriving from a scanned code: /dashboard/bills?order=<id> opens that bill
  // ready to collect. The diner holds the code up, whoever is charging them
  // points a camera at it, and the till is already on the right order — no
  // reading a code aloud across a counter and no hunting the list.
  //
  // The id in the URL grants nothing on its own: this page is staff-gated and
  // the bill has to be one of THIS restaurant's, which is why the match is
  // against the list the server already scoped rather than a fresh lookup.
  const scanned = useSearchParams().get("order");

  /**
   * Open the bill a scanned code points at.
   *
   * Matched against the list the server already scoped to this restaurant, so
   * another venue's code finds nothing here — and says so, rather than opening
   * silently onto the wrong thing or appearing to do nothing at all.
   */
  // A ticket's QR points here too, and a ticket is usually for a sale already
  // paid, which is no open bill. That sale opens in its detail (reprint, the
  // ticket PDF, a return). Read with the signed-in client, so row security
  // keeps it to this restaurant's orders like the history does.
  const [scannedOrder, setScannedOrder] = useState<BoardOrder | null>(null);
  const openScanned = useCallback(
    (orderId: string) => {
      const found = bills.find(b => b.orderIds.includes(orderId));
      if (found) { setSettling(found); return; }
      const lookup = createClient().from("orders").select("*").eq("restaurant_id", restaurantId).eq("id", orderId).maybeSingle();
      lookup.then(({ data, error }) => {
          // A failed read is not "not here": that would send the cashier
          // hunting for a sale that exists.
          if (error) toast(t("done.networkError"), "error");
          else if (data) {
            // Found, but no open bill: it was settled or cancelled. Say so,
            // rather than leaving the cashier to wonder why it isn't listed.
            if (isClosedSale(data as BoardOrder)) toast(t("scan.closed"));
            setScannedOrder(data as BoardOrder);
          }
          // Not one of this restaurant's sales at all: another location's,
          // or one the demo reset deleted. Named, so the cashier knows where
          // they are looking.
          else toast(t("scan.notHere", { restaurant: restaurantName }), "error");
        });
    },
    [bills, toast, t, restaurantId, restaurantName],
  );

  const consumedScan = useRef<string | null>(null);
  useEffect(() => {
    // A server refresh changes bills, not the cashier's decision to close.
    if (scanned === consumedScan.current) return;
    consumedScan.current = scanned;
    if (scanned) openScanned(scanned);
  }, [scanned, openScanned]);

  // "waiting 1h 40m" is a different sentence a minute later, so the server's
  // answer and the browser's disagree and React reports a hydration mismatch.
  // The wait is measured after mount instead — and again every half minute, so
  // a manager watching the list sees it climb rather than freeze.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);

  // A `PAY-` code (a split share's or part payment's receipt) names money,
  // not an order: the server says which orders it paid for.
  const byPayment = usePaymentCodeOrders(query);
  const shown = useMemo(
    () => byPayment ? billsWithOrders(bills, byPayment.orderIds) : bills.filter(b => matchesBill(b, query)),
    [bills, query, byPayment],
  );
  // An old four-character code can name orders on two bills: each one is
  // listed with its full code, and the cashier picks — never the first match.
  const choices = useMemo(() => {
    if (byPayment) return [];
    const ambiguous = new Set(ambiguousCodes(query, shown.flatMap(b => b.orderIds)));
    return shown.flatMap(b => b.orderIds
      .filter(id => idMatchesCode(id, query) && ambiguous.has(orderCode(id)))
      .map(id => ({ key: id, code: orderCode(id),
        where: b.tableLabel ? t("dash.tableN", { label: b.tableLabel }) : b.customerName })));
  }, [byPayment, query, shown, t]);
  const owed = currencyBalances(shown.map(b => ({ currency: b.currency ?? currency, amount: remainingBill(b) })));

  // Having a balance and asking for the bill are not the same: the first is
  // nearly the whole room, the second is somebody with a hand up. The ones
  // asking go on top and apart, because they are the ones to serve now.
  const waiting = useMemo(() => new Set(askedToPay), [askedToPay]);
  const toCollect = useMemo(
    () => shown.filter(b => b.tableId && waiting.has(b.tableId)),
    [shown, waiting],
  );
  const rest = useMemo(
    () => shown.filter(b => !(b.tableId && waiting.has(b.tableId))),
    [shown, waiting],
  );

  const openBill = (bill: OpenBill) => {
    if (bill.split && canSettle) setSettling(bill);
    else setChosen(bill);
  };

  const row = (bill: OpenBill) => (
    <OpenBillRow
      key={bill.key}
      bill={bill}
      currency={currency}
      now={now}
      canSettle={canSettle}
      updating={refreshing && refreshingBills.has(bill.tableId ?? bill.key)}
      onOpen={openBill}
      onCollect={setSettling}
    />
  );

  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb
            trail={[
              { labelKey: "nav.dashboard", href: "/dashboard" },
              { labelKey: "nav.bills" },
            ]}
          />
        </header>

        {/* Somebody is standing at a table waiting on these, so they lead. */}
        <BillApprovals requests={requests} writeOffs={writeOffs} currency={currency} />

        <div className="tt-section">
          <div className="tt-section-head">
            <h3 className="tt-serif tt-m-0">
              {t("dash.bills")}
            </h3>
            <span className="tt-muted tt-text-12">
              {balancesLabel(owed)}
            </span>
          </div>
          <p className="tt-muted tt-text-13 tt-mt-0">
            {t("dash.billsDesc")}
          </p>

          {/* Scanning sits beside the search, not instead of it: a diner who
              says their name or reads out their code is served exactly as
              before, and this is for the queue. */}
          <div className="tt-bill-find">
            <div className="tt-bill-search">
              <SearchIcon size={16} weight="bold" />
              <input
                className="tt-input"
                value={query}
                placeholder={t("dash.billsSearch")}
                aria-label={t("dash.billsSearch")}
                onChange={e => setQuery(e.target.value)}
              />
            </div>
            <ScanToCollect onFound={openScanned} />
            {loyalty && canSettle && <StampCard canOverride={canApprove} />}
          </div>

          <AmbiguousCodeNotice
            choices={choices}
            onPick={id => {
              const bill = shown.find(b => b.orderIds.includes(id));
              if (bill) openBill(bill);
            }}
          />

          {shown.length === 0 ? (
            <p className="tt-muted tt-mt-4 tt-mb-1">
              {t(emptyKey(byPayment))}
            </p>
          ) : (
            <div className="tt-bill-list">
              {toCollect.length > 0 && (
                <p className="tt-bill-group">{t("dash.toCollect")}</p>
              )}
              {toCollect.map(row)}
              {toCollect.length > 0 && rest.length > 0 && (
                <p className="tt-bill-group">{t("dash.stillOpen")}</p>
              )}
              {rest.map(row)}
            </div>
          )}
        </div>

        {/* Inside the container: outside it the log hugged the window edge
            while the card above respected the page margin, and the two sections
            lined up on neither side. */}
        {children}
      </div>

      {scannedOrder && (
        <OrderDetailDialog
          order={scannedOrder}
          currency={(scannedOrder as { currency?: string }).currency ?? currency}
          open
          onClose={() => setScannedOrder(null)}
        />
      )}

      {settling && (
        <SettleTableDialog
          loyalty={loyalty}
          open
          restaurantId={restaurantId}
          tableId={settling.tableId}
          // With no table, the bill is the order itself; `openBills` groups each
          // counter order into its own row, so there is exactly one.
          orderId={settling.tableId ? null : settling.orderIds[0]}
          tableLabel={
            settling.tableLabel ??
            [settling.code, settling.customerName].filter(Boolean).join(SEP)
          }
          currency={settling.currency ?? currency}
          canApprove={canApprove}
          canCollectInParts={canCollectInParts}
          canDiscount={canDiscount}
          canChargeAccount={canChargeAccount}
          canOfferSaldo={canOfferSaldo}
          onClose={() => setSettling(null)}
          onSettled={() => {
            setRefreshingBills(prev => new Set(prev).add(settling.tableId ?? settling.key));
            refresh();
          }}
          // The same promotion dialog the row opens, reached without leaving
          // the table: one dialog at a time, so collecting steps aside for it.
          onDiscount={() => {
            setChosen(settling);
            setSettling(null);
          }}
        />
      )}
      {chosen && (
        <BillDiscountDialog
          open
          bill={chosen}
          currency={currency}
          canApprove={canApprove}
          onClose={() => setChosen(null)}
          onApplied={refresh}
        />
      )}
    </div>
  );
}
