"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useT } from "@/lib/i18n/context";
import { dateLocale, formatMoney } from "@/lib/format";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { supportDecision, type SupportItem } from "@/lib/support-queue";
import { orderCode } from "@/lib/types";
import { SEP } from "@/lib/separator";

interface SupportQueueProps {
  items: SupportItem[];
  /** The most Support may decide on one request (`restaurants.support_limit`). */
  limit: number;
  /** The restaurant's currency, for the limit line. */
  currency: string;
}

/**
 * Support's "Solicitudes": every request waiting for a decision, oldest
 * first. A request Support may not decide stays in the line, disabled, with
 * who decides it — hiding it would make the line look shorter than it is.
 */
export default function SupportQueue({ items, limit, currency }: SupportQueueProps) {
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  // A payment whose currency is not verified yet says so, as Cuentas does.
  const money = (item: SupportItem, amount = item.amount): string => item.currency ? formatMoney(amount, item.currency)
    : `${amount.toFixed(2)}${SEP}${t("refunds.currencyUnknown")}`;
  const when = (iso: string): string => new Date(iso).toLocaleString(dateLocale(locale), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  async function send(item: SupportItem, approve: boolean): Promise<void> {
    const amount = item.kind === "orderRefund" ? item.outstandingAmount : item.amount;
    if (approve && !await confirm({
      title: t(`support.confirm.${item.kind}`, { amount: money(item, amount) }),
      message: t("support.confirmBody"),
      confirmLabel: t(item.kind === "discount" ? "support.approve" : "support.refund"),
    })) return;
    setBusy(item.id);
    try {
      const [url, body] = item.kind === "discount"
        ? ["/api/bill/discount/approve", { requestId: item.id, approve, ...(approve ? { reviewedAmount: item.amount } : {}) }]
        : item.kind === "refundDue" ? ["/api/refunds-due", { id: item.id }]
        : ["/api/order-refunds", { id: item.id }];
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) toast(data.error ?? t("done.networkError"), "error");
      else if (item.kind === "orderRefund") toast(t(data.completed ? "returns.done" : "returns.pending"), undefined);
      else toast(t(approve ? "support.done" : "support.rejected"));
      router.refresh();
    } catch {
      toast(t("done.networkError"), "error");
    } finally {
      setBusy(null);
    }
  }

  const where = (item: SupportItem): string => [
    item.kind === "orderRefund" && item.orderId ? orderCode(item.orderId) : null,
    item.kind === "discount" ? item.code : null,
    item.kind === "refundDue" && item.accountName ? t("refunds.account", { name: item.accountName }) : null,
    item.tableLabel ? t("refunds.table", { label: item.tableLabel }) : null,
    item.kind === "discount" ? t("support.askedBy", { who: item.requestedBy }) : null,
  ].filter(Boolean).join(SEP);

  return (
    <section className="tt-section">
      <div className="tt-section-head">
        <h2 className="tt-serif" style={{ margin: 0 }}>{t("support.title")}</h2>
        <span className="tt-muted" style={{ fontSize: 12 }}>{t("support.limit", { amount: formatMoney(limit, currency) })}</span>
      </div>
      <p className="tt-muted">{t("support.intro")}</p>
      {items.length === 0 && <p className="tt-muted" data-support-empty>{t("support.empty")}</p>}
      <ol className="tt-support-queue" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {items.map(item => {
          const decision = supportDecision(item, limit);
          const blocker = item.kind === "discount" ? item.approvalBlocker : null;
          return (
            <li key={`${item.kind}:${item.id}`} className="tt-bill-row tt-bill-approval" data-support-item={item.kind}>
              <div className="tt-bill-main">
                <span className="tt-muted tt-bill-sub">
                  {t(`support.kind.${item.kind}`)}
                  {/* How the money goes back: card, cash or terminal. */}
                  {item.kind === "orderRefund" && <>{SEP}{t(`returns.${item.source}`)}</>}
                  {SEP}{when(item.createdAt)}
                </span>
                <strong className="tt-bill-name">{money(item)}</strong>
                {item.kind === "orderRefund" && item.outstandingAmount !== item.amount && (
                  <span className="tt-bill-sub">{t("support.outstanding", { amount: money(item, item.outstandingAmount) })}</span>
                )}
                {where(item) && <span className="tt-bill-sub">{where(item)}</span>}
                {blocker && <span className="tt-muted tt-bill-sub">{t(blocker)}</span>}
                {item.kind === "refundDue" && item.feeOnly && <span className="tt-muted tt-bill-sub">{t("refunds.feePending")}</span>}
              </div>
              <div className="tt-bill-actions-row">
                {decision === "decide" ? <>
                  {!blocker && <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" disabled={busy !== null}
                    onClick={() => void send(item, true)}>
                    {t(item.kind === "discount" ? "support.approve" : "support.refund")}
                  </button>}
                  {item.kind === "discount" && <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" disabled={busy !== null}
                    onClick={() => void send(item, false)}>{t("support.reject")}</button>}
                </> : (
                  <span className="tt-muted tt-bill-sub">{t(decision === "overLimit" ? "support.overLimit" : "support.managerOnly")}</span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
