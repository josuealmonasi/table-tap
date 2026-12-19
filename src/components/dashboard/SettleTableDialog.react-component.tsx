"use client";

import SettleBillLoyalty from "./SettleBillLoyalty.react-component";
import { usePaymentCheck } from "@/hooks/usePaymentCheck";

import { useEffect, useRef, useState } from "react";
import { pollAfterSettle } from "@/lib/poll-after-settle";
import { useStaffSlotReceipts } from "@/hooks/useStaffSlotReceipts";
import SlotReceiptPrints from "./SlotReceiptPrints.react-component";
import TableSplitCollection from "./TableSplitCollection.react-component";
import SplitWriteOffDialog from "./SplitWriteOffDialog.react-component";
import type { StaffSlotSplit } from "@/lib/split-slots-staff";
import { SPLIT_POLL_MS } from "@/lib/poll";
import CashChange from "@/components/dashboard/CashChange.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { badgesChanged } from "@/hooks/useBadges";
import WriteOffDialog from "./WriteOffDialog.react-component";
import TableCalculator from "./TableCalculator.react-component";
import SettleBillLines from "./SettleBillLines.react-component";
import type { WriteOffReason } from "@/lib/write-off";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { tableBill, unpaidOrders } from "@/lib/table-bill";
import type { Order } from "@/lib/types";
import ChargeToAccountDialog from "@/components/dashboard/accounts/ChargeToAccountDialog.react-component";
import SaldoSpendDialog from "@/components/dashboard/SaldoSpendDialog.react-component";
import { useOnline } from "@/hooks/useOnline";
import { collectQuote } from "@/hooks/useSaldoSpend";
import { formatMoney } from "@/lib/format";
import { newRef } from "@/lib/collection-ref";

interface SettleTableDialogProps {
  open: boolean;
  loyalty?: boolean;
  onClose: () => void;
  restaurantId: string;
  /** The table being collected on, or null for a general-QR order. */
  tableId: string | null;
  /** The counter order being collected, when there is no table. */
  orderId?: string | null;
  tableLabel: string;
  currency: string;
  /** Refreshes the board once the table is settled. */
  onSettled: () => void;
  /** Owner or manager — a waiter may ask to cancel a bill, not cancel it. */
  canApprove: boolean;
  /** Opens the promotion dialog on this bill, where the screen has one. */
  onDiscount?: () => void;
  /** The plan carries waiter service. Without it /api/table-payment/part
   *  answers 403, so the door to the calculator is not offered. */
  canCollectInParts?: boolean;
  /** The plan carries staff discounts. Without it /api/bill/discount
   *  answers 403. */
  canDiscount?: boolean;
  /** The plan carries customer accounts. Without it /api/accounts/charge
   *  answers 403. */
  canChargeAccount?: boolean;
  canOfferSaldo?: boolean;
}

/**
 * What a table owes, and how the waiter closes it.
 *
 * The waiter is standing at the table with a card reader or a handful of cash,
 * so this is deliberately short: what they ordered, what to collect, and three
 * buttons. The amounts come from the same `tableBill` the diner saw, so the
 * two cannot disagree about what is owed.
 */
export default function SettleTableDialog({
  open,
  loyalty = false,
  onClose,
  restaurantId,
  tableId,
  orderId = null,
  tableLabel,
  currency: menuCurrency,
  onSettled,
  canApprove,
  onDiscount,
  canCollectInParts = true,
  canDiscount = true,
  canChargeAccount = false,
  canOfferSaldo = false,
}: SettleTableDialogProps) {
  const t = useT();
  const toast = useToast();
  const { online } = useOnline();
  const [writingOff, setWritingOff] = useState<StaffSlotSplit | null>(null);
  const [splits, setSplits] = useState<StaffSlotSplit[]>([]);
  const [orders, setOrders] = useState<Order[] | null>(null);
  // The bill could not be read. Never the same answer as a table that owes
  // nothing: a failed read used to become an empty bill, and the waiter was
  // told "this table owes nothing" by a server that had not said anything.
  const [unread, setUnread] = useState(false);
  // Reads the bill again now, joining a read already on its way.
  const reread = useRef<() => Promise<void>>(async () => {});
  const [attachingCard, setAttachingCard] = useState(false);
  const [cardCode, setCardCode] = useState<string | null>(null);
  const [skipTicketEmail, setSkipTicketEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  // The calculator, for a table paying a bit at a time.
  const [inParts, setInParts] = useState(false);
  // Transfer the bill to a customer's account.
  const [toAccount, setToAccount] = useState(false);
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null);
  const [ref] = useState(newRef);
  const [saldoOpen, setSaldoOpen] = useState(false);

  const { receipts, rememberReceipt } = useStaffSlotReceipts(`${open}:${restaurantId}:${tableId}:${orderId}`);

  useEffect(() => { setCardCode(null); setSkipTicketEmail(false); setOrders(null); setSplits([]); setUnread(false); setWritingOff(null); setToAccount(false); }, [open, restaurantId, tableId, orderId]);

  useEffect(() => {
    if (!open || inParts) return;
    let live = true;
    // The staff view: everything the table owes, not just this service. The
    // next read waits for this one to settle (or time out): a fixed 5 s tick
    // piled requests up on a slow database (audit of #648).
    const read = (signal: AbortSignal) => fetch(tableId ? `/api/table-bill?tableId=${tableId}` : `/api/table-bill?orderId=${orderId}`, { signal })
      .then(async r => {
        if (!r.ok) throw new Error(String(r.status));
        const d = await r.json();
        if (live) { setUnread(false); setOrders(d.orders ?? []); setSplits(d.splits ?? []); }
      })
      .catch(() => { if (live) setUnread(true); });
    const poll = pollAfterSettle(read, SPLIT_POLL_MS, {
      pauseWhenHidden: true, refreshOnVisible: true, cancelOnStop: true,
    });
    reread.current = poll.refresh;
    return () => {
      live = false;
      poll.stop();
      reread.current = async () => {};
    };
  }, [open, inParts, restaurantId, tableId, orderId]);

  // The waiter is settling the whole table, so nothing here is "mine".
  const currencies = [...new Set(unpaidOrders(orders ?? []).map(o => o.currency))];
  const currency = selectedCurrency && currencies.includes(selectedCurrency) ? selectedCurrency : currencies[0] ?? menuCurrency;
  const selectedOrders = orders?.filter(o => o.currency === currency) ?? null;
  const bill = selectedOrders ? tableBill(selectedOrders, []) : null;
  const chargeOrders = unpaidOrders(selectedOrders ?? []);
  const hasRetainedCoverage = chargeOrders.some(o => Number(o.collected ?? 0) > 0);
  useEffect(() => {
    if (hasRetainedCoverage) setToAccount(false);
  }, [hasRetainedCoverage]);

  async function refreshBill(): Promise<void> {
    try {
      const res = await fetch(tableId ? `/api/table-bill?tableId=${tableId}` : `/api/table-bill?orderId=${orderId}`);
      if (!res.ok) throw new Error("Could not refresh the bill");
      const data = await res.json();
      if (!Array.isArray(data.orders)) throw new Error("Could not read the refreshed bill");
      setOrders(data.orders); setSplits(data.splits ?? []); setUnread(false);
    } catch (error) { setUnread(true); throw error; }
  }
  const paymentCheck = usePaymentCheck(refreshBill, `${open}:${tableId}:${orderId}`);
  const collectionScope = tableId ? { kind: "table" as const, tableId, currency }
    : { kind: "orders" as const, orderIds: orderId ? [orderId] : [] };

  const slotSplits = splits.filter(s => s.currency === currency);

  async function writeOff(reason: WriteOffReason, note: string): Promise<void> {
    setBusy(true);
    try {
      const res = await fetch("/api/bill/write-off", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderIds: unpaidOrders(selectedOrders ?? []).map(o => o.id), reason, note }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        paymentCheck.capture(data, { kind: "orders", orderIds: unpaidOrders(selectedOrders ?? []).map(o => o.id) });
        toast(data.error ?? t("settle.failed"), "error");
        return;
      }
      // A waiter's is an ask: say so plainly rather than let them walk away
      // believing the table is cleared when it still owes.
      // A waiter's ask just joined the manager's queue.
      badgesChanged();
      toast(data.pending ? t("writeOff.sent") : t("writeOff.done"));
      setAsking(false);
      onSettled();
      onClose();
    } catch {
      // No catch at all until now: offline this threw straight past the toast
      // and the dialog just sat there, so the bill looked untouched and the
      // person had no idea whether they had asked for it twice.
      toast(t("offline.blocked"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function settle(settlement: "cash" | "card"): Promise<void> {
    setBusy(true);
    try {
      const res = await fetch("/api/table-payment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skipTicketEmail, ...(tableId ? { tableId, settlement, expected: bill?.total, currency, ref, orderIds: unpaidOrders(selectedOrders ?? []).map(o => o.id) } : { orderId, settlement, expected: bill?.total, currency }) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        paymentCheck.capture(data, collectionScope);
        toast(data.error ?? t("settle.failed"), "error");
        // Another phone divided it after this sheet opened: offer its parts now.
        if (data.code === "split") void reread.current();
        return;
      }
      const data = await res.json();
      toast(data.amount !== undefined ? t("settle.recorded", { amount: formatMoney(data.amount, data.currency), tip: formatMoney(data.tip, data.currency) }) : t("settle.done"));
      onSettled();
      onClose();
    } catch {
      // Money, so this never queues: a settlement replayed on reconnect is a
      // table charged twice. Refuse it and say why.
      toast(t("offline.blocked"), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {/* One dialog at a time. Asking why a bill is being cancelled replaces
          the settle sheet rather than stacking over it — two open dialogs trap
          focus against each other and take two Escapes to leave. */}
      <Modal
        open={open && !asking && !inParts && !writingOff && !saldoOpen}
        onClose={onClose}
        maxWidth={460}
        label={t("settle.open")}
      >
      <h3 className="tt-serif tt-mt-0 tt-mb-3">
        {/* A counter order is not a table: calling it "Mesa ORD-E2EC" leads
            with the one thing it does not have. */}
        {t(tableId ? "settle.title" : "settle.titleToGo", { label: tableLabel })}
      </h3>

      {paymentCheck.action}
      <SlotReceiptPrints receipts={receipts} />

      {currencies.length > 1 && <div role="group" aria-label={t("settle.currency")}>
        <p className="tt-muted">{t("settle.mixed")}</p>
        {currencies.map(c => <button key={c} className="tt-tip-chip" disabled={busy} onClick={() => setSelectedCurrency(c)}>
          {formatMoney(tableBill((orders ?? []).filter(o => o.currency === c), []).total,c)}
        </button>)}
      </div>}

      {unread ? (
        <>
          <p className="tt-field-error" role="alert">{t("settle.loadFailed")}</p>
          <div className="tt-bill-actions">
            <button
              className="tt-btn tt-btn-primary tt-btn-lg tt-w-full"
              onClick={() => void reread.current()}
            >
              {t("settle.retry")}
            </button>
          </div>
        </>
      ) : !bill ? (
        <p className="tt-muted">{t("common.loading")}</p>
      ) : bill.settled ? (
        <p className="tt-muted">{t("settle.nothing")}</p>
      ) : (
        <>
          <SettleBillLines bill={{ ...bill, paid: tableBill(orders ?? [], []).paid }} currency={currency} />
          {open && !inParts && !asking && !writingOff && <SettleBillLoyalty key={`${tableId}:${orderId}`}
            tableId={tableId} orderId={orderId} loyalty={loyalty} showTicketEmail={slotSplits.length === 0}
            disabled={busy} code={cardCode} skip={skipTicketEmail} onAttachBusy={setAttachingCard}
            onCode={setCardCode} onSkip={setSkipTicketEmail} />}
          {/* No box of its own (display: contents): a <fieldset> here broke the
              dialog's direct-child layout and pushed the cash amounts against
              its edge at 360px. inert still blocks every control below while
              a card is being attached. */}
          <div inert={attachingCard} className="tt-contents">
          {slotSplits.length > 0 ? <TableSplitCollection canApprove={canApprove} onWriteOff={setWritingOff} splits={slotSplits}
            remaining={bill.total} refresh={refreshBill} onCollected={onSettled} onReceipt={rememberReceipt} /> : <>
          <CashChange amount={bill.total} currency={currency} />

          <div className="tt-bill-actions">
            <button
              className="tt-btn tt-btn-primary tt-btn-lg tt-w-full"
              disabled={busy}
              data-whole-bill-collect
              onClick={() => settle("cash")}
            >
              {t("settle.cash")}
            </button>
            <button
              className="tt-btn tt-btn-outline tt-btn-lg tt-w-full tt-mt-2"
              disabled={busy}
              data-whole-bill-collect
              onClick={() => settle("card")}
            >
              {t("settle.card")}
            </button>
            {canOfferSaldo && online && currency === "MXN" && slotSplits.length === 0 && <button className="tt-btn tt-btn-outline tt-btn-lg tt-w-full tt-mt-2" disabled={busy} onClick={() => setSaldoOpen(true)}>{t("saldoSpend.paid")}</button>}
            {/* Tables only: a counter order is one person at a till paying
                for one thing, and offering to divide it is offering something
                nobody standing there has ever asked for. */}
            {/* And only where the plan carries it: `/api/table-payment/part`
                refuses without waiter service, so on `carta` this button
                opened a calculator that answered 403 to whatever the waiter
                typed — with the customer's cash already on the table. */}
            {canChargeAccount && (
              <button
                className="tt-btn tt-btn-outline tt-btn-lg tt-w-full tt-mt-2"
                disabled={busy || hasRetainedCoverage}
                onClick={() => setToAccount(true)}
              >
                {t("accounts.chargeOpen")}
              </button>
            )}
            {canChargeAccount && hasRetainedCoverage && <p className="tt-muted">{t("accounts.chargePartlyPaid")}</p>}
            {tableId && canCollectInParts && (
              <button
                className="tt-btn tt-btn-outline tt-btn-lg tt-w-full tt-mt-2"
                disabled={busy}
                onClick={() => setInParts(true)}
              >
                {t("settle.parts")}
              </button>
            )}
            {/* Last, and quiet: a table that walks out is the exception, and
                the board filling with debts nobody can clear is worse than
                admitting one was never paid.

                Tables only: a counter order nobody collected is cancelled on
                the board, which already asks for a reason, rather than through
                a path here that assumes a table. */}
            {tableId && <button
              className="tt-btn tt-btn-outline tt-btn-lg tt-w-full tt-mt-2"
              disabled={busy}
              onClick={() => setAsking(true)}
            >
              {canApprove ? t("settle.writeOff") : t("writeOff.request")}
            </button>}
          </div>
          </>}
          </div>
        </>
      )}
      </Modal>
      {open && writingOff && <SplitWriteOffDialog split={writingOff} orders={orders ?? []} canApprove={canApprove}
        onRefresh={refreshBill} onClose={() => setWritingOff(null)} onApplied={() => { void reread.current(); onSettled(); }} />}

      {tableId && (
        <TableCalculator
          canApprove={canApprove}
          initialSkipTicketEmail={skipTicketEmail}
          cardCode={cardCode}
          open={open && inParts}
          onClose={() => {
            setInParts(false);
            onClose();
          }}
          tableId={tableId}
          tableLabel={tableLabel}
          currency={currency}
          onCollected={onSettled}
          onDiscount={canDiscount ? onDiscount : undefined}
        />
      )}
      {bill && orders && canChargeAccount && !hasRetainedCoverage && (
        <ChargeToAccountDialog
          open={open && toAccount && !unread}
          onClose={() => setToAccount(false)}
          orderIds={chargeOrders.map(o => o.id)}
          amount={bill.total}
          currency={currency}
          label={tableLabel}
          onRefresh={refreshBill}
          onCharged={() => {
            onSettled();
            onClose();
          }}
        />
      )}
      {bill && (
        <WriteOffDialog
          open={asking}
          onClose={() => setAsking(false)}
          amount={bill.total}
          currency={currency}
          canApprove={canApprove}
          busy={busy}
          paymentCheck={paymentCheck.action}
          onSubmit={writeOff}
        />
      )}
      {bill && (
        <SaldoSpendDialog till={false} open={open && saldoOpen} onClose={() => setSaldoOpen(false)} currency={currency}
          scope={{ maxCents: Math.round(bill.total * 100), tableId, orderIds: chargeOrders.map(o => o.id) }}
          settle={(quoteId, tender, resent) => collectQuote(quoteId, tender, resent, t("settle.failed"), skipTicketEmail)}
          onPaid={() => { setSaldoOpen(false); onSettled(); onClose(); }} />
      )}
    </>
  );
}
