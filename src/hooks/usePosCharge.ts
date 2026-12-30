"use client";

import { saveSaleEmail } from "@/lib/loyalty/save-sale-email";
import { orderItemsWithRevenue } from "@/lib/order-line-revenue";
import type { PricedCart } from "@/lib/pricing";

import type { PendingOrderDetails } from "@/components/ui/PendingOrder.react-component";
import { beginPosSend } from "@/lib/pos-sending";
import { rememberLastSale } from "@/lib/pos-last-sale";
import { refusalSettles } from "@/hooks/useRetryIntent";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { shortMessage } from "@/lib/stock-message";
import { formatMoney } from "@/lib/format";
import { reserveReceiptPopup, type ReceiptPopup } from "@/lib/receipt-popup";
import { fetchTicketPdf } from "@/lib/ticket-print";
import type { Restaurant } from "@/lib/types";
import type { AccountListItem } from "@/hooks/useOpenAccounts";
import type { usePosCart } from "@/hooks/usePosCart";
import type { usePosSaleDetails } from "@/hooks/usePosSaleDetails";
import type { PosTicket } from "@/components/dashboard/pos/PosTicketModal.react-component";
import type { HeldSale } from "@/lib/offline-sales";
import { offlineReceipt } from "@/lib/offline-receipt";
import { orderCode } from "@/lib/types";
import { useLocale } from "@/lib/i18n/context";
import { dateLocale } from "@/lib/format";
import { MAX_TILL_LINES } from "@/lib/cart-limits";
import { useSaldoRecovery } from "@/hooks/useSaldoRecovery";
import type { SaldoTender } from "@/hooks/useSaldoSpend";
import { spendOutcome, type SpendOutcome } from "@/lib/saldo/spend-outcome";

export interface PendingAccountSale extends PendingOrderDetails {
  name: string;
  amount: number;
  currency: string;
}

interface PosChargeInput {
  collectorContext: string;
  /** The cash shift this till knows to be open; a cash sale held offline is recorded in it. */
  cashShiftId?: string;
  collector: string;
  restaurant: Restaurant;
  cart: ReturnType<typeof usePosCart>;
  details: ReturnType<typeof usePosSaleDetails>;
  /** False when no mail provider is configured — then emailing is not offered. */
  canEmailReceipt: boolean;
  /** What the till prices the sale at: offline, it is also what is charged. */
  pricing: PricedCart;
  liveRefresh?: { refresh: () => void; hold: () => () => void };
  /** The device's own store, for a sale rung with no connection. */
  offline: {
    hold: (sale: HeldSale) => boolean;
    acknowledge: (sale: HeldSale, data: unknown) => boolean;
    discard: (sale: HeldSale) => void;
    setOnline: (online: boolean) => void;
  };
}

/**
 * Ringing a sale at the till: the request, the answer, and the ticket.
 *
 * Nothing reaches the server until the money is in the drawer, and then it is
 * one request that creates the order already paid and already on the pass.
 * The sale is saved on the device before that request leaves, and let go only
 * when the server says it is settled — a hung request or a restarted tablet
 * must not erase money already taken.
 */
export function usePosCharge({ collector, collectorContext, cashShiftId, restaurant, cart, details, canEmailReceipt, pricing, offline, liveRefresh }: PosChargeInput) {
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const router = useRouter();
  const refresh = liveRefresh?.refresh ?? (() => { if (navigator.onLine !== false) router.refresh(); });
  const { lines } = cart;
  const { tipPct, tipCustom } = details;
  const accountRequest = useRef<string | null>(null);
  const accountReview = useRef<{ name: string; amount: number; currency: string } | null>(null);
  // Whether the account request now on its way is a retry of one that went unconfirmed.
  const accountResent = useRef(false);
  const inFlight = useRef(false);
  const saldoOutcome = useRef<SpendOutcome>({ state: "unknown" });
  const [busy, setBusy] = useState(false);
  const [, refreshAccount] = useState(0);
  const [ticket, setTicket] = useState<PosTicket | null>(null);
  /** How the customer is paying, asked about before the sale is sent. */
  const [pending, setPending] = useState<"cash" | "card" | null>(null);

  // An account charge left unanswered before a reload: the same request, sent
  // again under the same reference, gets back the sale it rang (bl39 #1).
  const restoredAccount = cart.heldAccount;
  useEffect(() => {
    if (!restoredAccount || accountRequest.current) return;
    accountRequest.current = restoredAccount.request;
    accountReview.current = restoredAccount.review;
    accountResent.current = true;
    refreshAccount(n => n + 1);
  }, [restoredAccount]);

  const saldoUnknown = useSaldoRecovery(cart.restoredSaldo, collected => {
    cart.holdSaldo?.(null);
    if (collected) { cart.clear(); details.reset(); refresh(); }
  });

  /** The account request is answered for good: forget it here and on the device. */
  function settleAccount(): void {
    accountRequest.current = null;
    accountReview.current = null;
    cart.holdAccount?.(null);
  }

  /** Too many lines for one till sale: refused before any money is collected. */
  function overLimit(): boolean {
    if (lines.length <= MAX_TILL_LINES || accountRequest.current) return false;
    toast(t("pos.tooManyLines", { n: MAX_TILL_LINES }), "error");
    return true;
  }

  /** Asking how the customer pays is the moment before money changes hands. */
  function ask(method: "cash" | "card" | null): void {
    if (method && saldoUnknown) { toast(t("saldoSpend.checking"), "error"); return; }
    if (method && overLimit()) return;
    setPending(method);
  }

  const money = (n: number) => formatMoney(n, restaurant.currency);
  // Paperless unless the restaurant asked for paper (off by default).
  const printsAtTill = restaurant.print_ticket_at_till === true;

  /**
   * Prints the ticket when nobody asked for it by email.
   *
   * Through the browser's own print dialog, which means any printer the
   * counter machine can already see — USB, Ethernet, AirPrint — works with
   * nothing to integrate. Chrome started with `--kiosk-printing` puts it on
   * the roll with no dialog at all, which is what a counter actually wants.
   *
   * The receipt itself is the server's, unchanged: the same document that goes
   * in the email. `printableReceipt` only describes the paper — an 80mm page
   * with the screen's greys pushed to black — so a printed ticket cannot drift
   * away from an emailed one.
   */
  function printReceipt(html: string, paper?: ReceiptPopup): void {
    paper?.print(html, restaurant.name);
  }

  /**
   * A sale the server recorded prints as the 80 mm ticket (legal data, visit
   * card, the order's QR). Only when that PDF cannot be had — a sale put on an
   * account, or the PDF request failing — does the email's HTML go on paper.
   */
  async function printSale(orderId: string | null, html: string, paper: ReceiptPopup): Promise<void> {
    if (orderId) {
      try { paper.printPdf((await fetchTicketPdf({ orderId })).blob); return; }
      catch { /* The sale is recorded; the HTML ticket is better than none. */ }
    }
    printReceipt(html, paper);
  }

  /** Paper opened only if it turns out to be needed: the email fallback. */
  function reserveLate(): ReceiptPopup | undefined {
    if (details.noTicket || !printsAtTill) return undefined;
    let real: ReceiptPopup | null = null;
    const open = () => real ??= reserveReceiptPopup(reason => {
      toast(t(reason === "blocked" ? "pos.printBlocked" : "pos.printFailed"), "error");
    });
    return { print: (html, title) => open().print(html, title), printPdf: pdf => open().printPdf(pdf), close: () => real?.close() };
  }

  /**
   * The sale stays on this device: give the customer their ticket, and send it
   * when the connection returns. It is already saved, with the time it was
   * taken, so a late send records it as it happened. Only money already in
   * hand — an account's ceiling cannot be checked without the server.
   */
  function showHeld(sale: HeldSale, answered = false, paper?: ReceiptPopup, emailRequested = false): void {
    const receiptHtml = details.noTicket ? undefined : offlineReceipt(
      { loyaltyLabel: sale.loyaltyLabel, posRef: sale.posRef, at: sale.at, lines: sale.items, charge: sale.charge, method: sale.method, currency: restaurant.currency },
      { name: restaurant.name, timeZone: restaurant.timezone ?? "America/Mexico_City", locale: dateLocale(locale),
        facturaUrl: restaurant.factura_requests_enabled === false ? undefined
          : new URL(`/r/${restaurant.id}/factura`, window.location.origin).href }, t,
    );
    if (receiptHtml && paper) printReceipt(receiptHtml, paper);
    // Kept even when it printed: a blocked or jammed print must still leave
    // the cashier a way to the ticket before the sale reaches the server.
    setTicket({ code: orderCode(sale.posRef), total: sale.charge.total, handedOver: !sale.preparationPending, offline: true, answered,
      receiptHtml, emailRequested });
    rememberLastSale(restaurant.id, sale.items);
    cart.clear();
    details.reset();
  }

  /** Ring it up. The money is already in the drawer by the time this runs. */
  async function charge(
    method: "cash" | "card" | "account" | "saldo",
    account?: AccountListItem,
    saldo?: { quoteId: string; posRef: string; terminalRef: string; resent: boolean },
  ): Promise<void> {
    if (saldoUnknown) { toast(t("saldoSpend.checking"), "error"); return; }
    if (inFlight.current || busy || (lines.length === 0 && !accountRequest.current)) return;
    if (overLimit()) return;
    if (accountRequest.current) method = "account";
    setPending(null);
    // One reference per sale, made before anything is sent: a request that
    // dies on the way and is held and sent again is the same sale, rung once.
    const posRef = saldo?.posRef ?? (accountRequest.current ? JSON.parse(accountRequest.current).posRef as string : crypto.randomUUID());
    // A held account request has been sent before: this is its retry.
    const retriedAccount = accountRequest.current !== null;
    accountResent.current = retriedAccount;
    const saleEmail = canEmailReceipt && !details.noTicket && (!details.loyaltyCard || details.cardEmail === null)
      ? details.email.trim() || undefined : undefined;
    // The one-sale email already delivers this ticket. A lost card-save reply must not send it twice.
    const skipTicketEmail = details.skipTicketEmail || details.noTicket || Boolean(details.loyaltyCard && saleEmail) || undefined;
    const sale: HeldSale | null = method === "account" || saldo ? null : {
      loyaltyAttachment: details.loyaltyCard?.attachment,
      loyaltyLabel: details.loyaltyCard?.attachment ? details.loyaltyCard.suffix : undefined,
      skipTicketEmail,
      preparationPending: navigator.onLine,
      posRef, collector, collectorContext, restaurantId: restaurant.id, at: new Date().toISOString(), method: method === "card" ? "card" : "cash", items: orderItemsWithRevenue(lines, pricing),
      // The tax rate it was sold under travels with it: replayed tomorrow, a
      // sale took today's rate (C6, end-to-end review).
      charge: { subtotal: pricing.subtotal, serviceFee: pricing.serviceFee, tip: pricing.tip, discount: pricing.discount, total: pricing.total, taxPct: Number(restaurant.tax_pct) || 0 }, currency: restaurant.currency, tipPct: tipCustom === null ? tipPct : undefined, tipAmount: tipCustom ?? undefined,
      customerName: details.customerName.trim() || undefined, note: details.note.trim() || undefined,
      terminalRef: method === "card" ? details.terminalRef.trim() || undefined : undefined,
      // The drawer that took the cash, as this till knew it when the sale was
      // taken: a late upload must not land in whichever shift is open then
      // (bl39 finding 2). The server queues it if that shift has closed.
      cashShiftId: method === "cash" ? cashShiftId : undefined,
    };
    const finishSend = sale && navigator.onLine ? beginPosSend(restaurant.id, posRef) : () => {};
    // Save before fetch: a hung request and a tablet restart must not erase collected money.
    if (sale && !offline.hold(sale)) {
      finishSend();
      toast(t("pos.offlineNoStorage"), "error");
      return;
    }
    // Until it is answered, a reload replays the held sale instead of offering its lines again (C1).
    if (sale) cart.charging?.(posRef);
    // Reserved during the tap only when the ticket will print: a sale sent by
    // email would otherwise flash an empty window (a new tab on an iPad) on
    // every charge. If that email fails, the fallback print opens late and may
    // be blocked; the toast says so and Orders reprints it.
    const cardEmailActive = Boolean(canEmailReceipt && details.cardEmail && !details.skipTicketEmail && !details.noTicket);
    const printsHere = printsAtTill && !details.noTicket && !saleEmail && !cardEmailActive;
    const paper = !printsHere ? reserveLate() : reserveReceiptPopup(reason => {
      // A blocked pop-up must not look like a printed ticket.
      toast(t(reason === "blocked" ? "pos.printBlocked" : "pos.printFailed"), "error");
    });
    if (!navigator.onLine) {
      offline.setOnline(false);
      // Held: showHeld clears the cart and its charging marker together.
      if (sale) showHeld(sale, false, paper, Boolean(saleEmail));
      else toast(t("pos.offlineNoAccount"), "error");
      paper?.close();
      finishSend();
      return;
    }
    setBusy(true);
    inFlight.current = true;
    const resumeRefresh = liveRefresh?.hold();
    try {
      // Saving a card address is optional: a failed save must never hold up collected money.
      if (!retriedAccount && !saldo?.resent && canEmailReceipt && details.saveCardEmail && details.emailConsent && details.loyaltyCard && details.email.trim() && !details.noTicket && details.cardEmail === null) {
        const outcome = await saveSaleEmail(details.loyaltyCard.code, details.email.trim());
        if (outcome === "failed") toast(t("cardEmail.saveFailed"), "error");
        if (outcome === "submitted") toast(t("cardEmail.pending"));
      }
      let res: Response;
      try {
        const request = JSON.stringify({
          posRef,
          loyaltyAttachment: details.loyaltyCard?.attachment,
          skipTicketEmail,
          collectorContext,
          currency: restaurant.currency,
          restaurantId: restaurant.id,
          collected: sale ? { at: sale.at, ...sale.charge } : undefined,
          items: lines,
          method,
          saldoQuote: saldo?.quoteId,
          accountId: account?.id,
          customerName: details.customerName.trim() || undefined,
          note: details.note.trim() || undefined,
          // On an account the tip waits for the day it is paid.
          tipPct: account ? undefined : tipCustom === null ? tipPct : undefined,
          tipAmount: account ? undefined : (tipCustom ?? undefined),
          email: saleEmail,
          noReceipt: details.noTicket || undefined,
          terminalRef: method === "card" ? (saldo ? saldo.terminalRef : details.terminalRef.trim()) || undefined : undefined,
        });
        if (method === "account" && !accountRequest.current) {
          accountRequest.current = request;
          accountReview.current = { name: account?.name ?? account?.id ?? "", amount: Math.round((pricing.total - pricing.tip) * 100) / 100, currency: restaurant.currency };
          // Saved before it leaves: a reload after the server committed must
          // retry this request and reference, not ring the cart again.
          cart.holdAccount?.({ request, review: accountReview.current });
        }
        if (saldo) {
          // From here the sale may exist: a reload must ask before it sells this cart again.
          saldoOutcome.current = { state: "unknown" };
          cart.holdSaldo?.(saldo.quoteId);
        }
        res = await fetch("/api/pos/order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: accountRequest.current ?? request,
        });
      } catch {
        // The request never came back. If it never arrived, holding it is the
        // only record of the sale; if it did, sending it again is answered
        // with the sale it already rang.
        offline.setOnline(false);
        if (sale) showHeld(sale, false, paper, Boolean(saleEmail));
        else if (!saldo) toast(t("done.networkError"), "error");
        return;
      }
      // The charging marker stays until the body is read and the attempt is
      // resolved: headers with a stalled body are not an answer, and a reload
      // then must leave the held receipt to replay rather than restore the
      // cart under a new reference (bl39 #1).
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // A first send is the only request that ever carried this reference,
        // so its refusal settles it; a retry's never does (`refusalSettles`).
        if (refusalSettles(res.status, retriedAccount) && !data.held) settleAccount();
        // A refusal is the sale not happening — out of stock, the menu closed,
        // an account at its ceiling. The held copy goes and the cart stays, so
        // the cashier fixes it or hands the money back, as before the till
        // held sales. Kept, the copy would be sent again through the offline
        // path, which floors stock instead of refusing, and ring the very sale
        // that was refused. Only an answer that says nothing (a 5xx), or one
        // that says the money is already in the drawer (`held`), keeps the
        // sale on this device.
        if (sale && (res.status >= 500 || data.held)) showHeld(sale, true, paper, Boolean(saleEmail));
        else if (sale) {
          offline.discard(sale);
          // Refused: the cart stays to fix, so it is no longer being charged.
          cart.charging?.(null);
        }
        if (saldo) {
          const short = data.code === "outOfStock" ? shortMessage(data.short ?? [], t) : undefined;
          saldoOutcome.current = spendOutcome(res.status, short ? { ...data, error: short } : data, saldo.resent, t("done.networkError"));
          return;
        }
        if (data.code === "outOfStock") {
          // With the numbers in it. The refusal has always known how many are
          // left and every screen dropped them, so the answer to "how many can
          // I have then?" was a trip to the kitchen.
          toast(shortMessage(data.short ?? [], t), "error");
        } else {
          toast(data.error ?? t("done.networkError"), "error");
        }
        return;
      }
      if (sale && !offline.acknowledge(sale, data)) {
        showHeld(sale, true, paper, Boolean(saleEmail));
        toast(t("pos.saleNeedsReview"), "error");
        return;
      }
      if (method === "account" && (!data.settled || !data.onAccount)) {
        toast(t("done.networkError"), "error");
        return;
      }
      if (accountRequest.current) settleAccount();
      if (data.onAccount) {
        toast(
          t("accounts.charged", {
            name: data.onAccount.name,
            amount: money(Number(data.total)),
          }),
        );
      }
      // Recorded, whatever happens to the paper below.
      if (saldo) saldoOutcome.current = spendOutcome(res.status, data, saldo.resent, "");
      if (data.receipt === "failed") toast(t("pos.receiptFailed"), "error");
      else if (data.receipt === "sent") toast(t("pos.receiptSent"));
      // No address, or an address the mail never reached: it prints.
      // A card sends its ticket automatically; printing here would make an unwanted paper copy.
      if (data.receiptHtml && paper && !cardEmailActive) {
        const saleId = !data.onAccount && typeof data.orderId === "string" ? data.orderId : null;
        await printSale(saleId, data.receiptHtml, paper);
      }
      setTicket({
        code: data.code,
        total: data.total,
        handedOver: Boolean(data.handedOver),
        // Offered on the confirmation whether or not it printed: paperless, or
        // a print the browser blocked, leaves one tap to the ticket.
        receiptHtml: data.receiptHtml ?? undefined,
        // Paid now, so it can stand behind a visit-card stamp; a sale put on
        // an account is not paid yet.
        orderId: !data.onAccount && typeof data.orderId === "string" ? data.orderId : undefined,
      });
      // Kept on this device, so the next "same again" is one tap.
      rememberLastSale(restaurant.id, cart.lines);
      cart.clear();
      details.reset();
      // The kitchen board and the badges have a new ticket to show.
      refresh();
    } catch {
      if (sale) showHeld(sale, false, paper, Boolean(saleEmail));
      toast(t("done.networkError"), "error");
    } finally {
      finishSend();
      paper?.close();
      inFlight.current = false;
      setBusy(false);
      resumeRefresh?.();
    }
  }

  /** Ring the cart against a quote. Paid, refused, or not known: the dialog waits for one of the first two. */
  async function chargeSaldo(quoteId: string, posRef: string, tender: SaldoTender, resent: boolean): Promise<SpendOutcome> {
    // Nothing leaves when charge() turns back early, so a first send is refused, not lost.
    saldoOutcome.current = resent ? { state: "unknown" } : { state: "refused", error: t("done.networkError") };
    await charge(tender.method, undefined, { quoteId, posRef, terminalRef: tender.terminalRef, resent });
    if (saldoOutcome.current.state !== "unknown") cart.holdSaldo?.(null);
    return saldoOutcome.current;
  }

  // Not while the first send is on its way: the request is held from the
  // moment it goes out, and «no se confirmó» over a sale being rung read as a
  // sale that had failed. Only once a send ended unconfirmed, and its retries.
  const accountRetry: PendingAccountSale | null = accountRequest.current && accountReview.current && (accountResent.current || !busy)
    ? { ...JSON.parse(accountRequest.current), ...accountReview.current } : null;
  function discardAccount(): void {
    if (inFlight.current) return;
    settleAccount();
    setPending(null);
    // Refs alone do not redraw the panel when the warning is confirmed.
    refreshAccount(n => n + 1);
  }
  return { charge, chargeSaldo, busy, pending, setPending: ask, ticket, setTicket, accountRetry, discardAccount };
}
