"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal.react-component";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { formatMoney } from "@/lib/format";
import { accountLink, formatCode } from "@/lib/accounts";
import { qrSvg } from "@/lib/qr";
import type { StatementDay } from "@/lib/accounts";
import type { AccountListItem } from "@/hooks/useOpenAccounts";
import StatementDays from "@/components/accounts/StatementDays.react-component";
import AccountCreditDialog from "./AccountCreditDialog.react-component";
import SettleAccountDialog from "./SettleAccountDialog.react-component";
import { limitCurrencyFor, owedLabel, type CurrencyBalance } from "@/lib/currency-balances";

interface AccountDialogProps {
  account: AccountListItem | null;
  onClose: () => void;
  currency: string;
  timeZone: string;
  /** Managers and owners move a ceiling; everyone who takes money does the rest. */
  canManage: boolean;
  onChanged: () => void;
}

interface StaffStatement {
  currency?: string | null;
  balances?: CurrencyBalance[];
  owed: number;
  days: StatementDay[];
  chargedBy: Record<string, string | null>;
  openOrders?: Record<string, string[]>;
}

/**
 * One account: what it owes and for what, its QR for the customer to check it
 * on their phone, and what the staff can do to it — collect it, move its
 * ceiling, give it a new code, close it once it owes nothing.
 */
export default function AccountDialog({ account, onClose, currency, timeZone, canManage, onChanged }: AccountDialogProps) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [statement, setStatement] = useState<StaffStatement | null>(null);
  const [failed, setFailed] = useState(false);
  const [svg, setSvg] = useState<string | null>(null);
  const [crediting, setCrediting] = useState<StatementDay["charges"][number] | null>(null);
  const [collecting, setCollecting] = useState<string | null>(null);
  const [limit, setLimit] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // The list carries no account's link; this account's comes with its statement.
  const [code, setCode] = useState<string | null>(null);
  const link = account && code && typeof window !== "undefined" ? accountLink(window.location.origin, code) : "";

  useEffect(() => {
    if (!account) return;
    let live = true;
    setStatement(null);
    setCode(null);
    setCrediting(null);
    setFailed(false);
    setLimit(String(account.credit_limit));
    fetch(`/api/accounts?id=${account.id}`)
      .then(async r => {
        if (!r.ok) throw new Error(String(r.status));
        const d = await r.json();
        if (live) { setStatement(d.statement); setCode(d.account?.code ?? null); }
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [account, attempt]);

  useEffect(() => {
    if (!link) return;
    let live = true;
    void qrSvg(link).then(s => live && setSvg(s));
    return () => {
      live = false;
    };
  }, [link]);

  if (!account) return null;
  const balances = statement?.balances ?? account.balances ?? [{ currency: account.currency ?? currency, amount: account.owed }];
  const selected = balances.find(b => b.currency === collecting) ?? balances[0];
  const hasDebt = balances.some(b => b.amount > 0);
  // The ceiling reads in the currency it was approved in; a new one is
  // approved in the currency the statement shows it owes in (backlog 35, finding 2).
  const limitMoney = formatMoney(Number(account.credit_limit), account.credit_currency ?? currency);
  const approveIn = statement ? limitCurrencyFor(statement.balances, currency) : null;

  async function change(body: Record<string, unknown>, done: string): Promise<void> {
    setError(null);
    try {
      const res = await fetch("/api/accounts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: account!.id, ...body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      toast(done);
      onChanged();
    } catch {
      setError(t("done.networkError"));
    }
  }

  return (
    <>
      <Modal open={!crediting} onClose={onClose} maxWidth={560} title={account.name}>
        <p className="tt-account-owed">
          {t("accounts.owesOf", { owed: owedLabel(balances, account.currency ?? currency), limit: limitMoney })}
        </p>
        {account.email && <p className="tt-muted tt-mt-0">
          {account.email}{" "}
          {canManage && <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={async () => {
            const ok = await confirm({ title: t("accounts.removeEmail"), message: t("accounts.removeEmailConfirm"), confirmLabel: t("accounts.removeEmail") });
            if (!ok) return;
            setError(null);
            try {
              const res = await fetch("/api/account/remove-email", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: account.id }) });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) { setError(data.error ?? t("apiErr.generic")); return; }
              toast(t("accounts.removeEmailDone"));
              onChanged();
            } catch { setError(t("done.networkError")); }
          }}>{t("accounts.removeEmail")}</button>}
        </p>}

        {failed ? (
          <p className="tt-field-error" role="alert">
            {t("accounts.statementFailed")}{" "}
            <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={() => setAttempt(n => n + 1)}>
              {t("fallback.retry")}
            </button>
          </p>
        ) : !statement ? (
          <p className="tt-muted">{t("common.loading")}</p>
        ) : (
          <StatementDays
            days={statement.days.map(d => ({
              ...d,
              charges: d.charges.map(c => ({ ...c, chargedBy: statement.chargedBy[c.orderId] ?? null })),
            }))}
            currency={currency}
            timeZone={timeZone}
            onCredit={canManage ? setCrediting : undefined}
          />
        )}

        <div className="tt-bill-actions">
          {account.status === "open" && hasDebt && statement && balances.map(b => (
            <button type="button" className="tt-btn tt-btn-primary tt-btn-lg tt-w-full" key={b.currency} onClick={() => setCollecting(b.currency)}>
              {t("accounts.settleOpen", { amount: formatMoney(b.amount,b.currency) })}
            </button>
          ))}
        </div>

        <section className="tt-account-qr">
          {svg ? (
            // Generated here from the account's own link: nothing from outside is drawn.
            <div className="tt-account-qr-img" dangerouslySetInnerHTML={{ __html: svg }} />
          ) : (
            <div className="tt-account-qr-img" aria-hidden="true" />
          )}
          <div>
            <p className="tt-card-code">{code ? formatCode(code) : "\u2026"}</p>
            <p className="tt-muted tt-text-13">{t("accounts.qrHint")}</p>
            {code && (
              <a className="tt-btn tt-btn-ghost tt-btn-sm" href={`/cuenta/${code}`} target="_blank" rel="noopener">
                {t("accounts.openStatement")}
              </a>
            )}
          </div>
        </section>

        {error && <p className="tt-field-error" role="alert">{error}</p>}

        {canManage && account.status === "open" && (
          <form
            className="tt-field tt-account-limit"
            onSubmit={e => {
              e.preventDefault();
              if (approveIn) void change({ action: "limit", limit: Number(limit), currency: approveIn }, t("accounts.limitChanged"));
            }}
          >
            <label className="tt-mod-label" htmlFor="account-limit">
              {approveIn ? t("accounts.limitIn", { currency: approveIn }) : t("accounts.limit")}
            </label>
            {!account.credit_currency && <p className="tt-muted tt-text-13 tt-mt-0">{t("accounts.limitUnconfirmed")}</p>}
            <div className="tt-row tt-gap-2">
              <input id="account-limit" className="tt-input" inputMode="decimal" value={limit} onChange={e => setLimit(e.target.value)} />
              <button type="submit" className="tt-btn tt-btn-ghost tt-btn-sm" disabled={!approveIn}>{t("accounts.limitSave")}</button>
            </div>
          </form>
        )}

        {account.status === "open" && (
          <div className="tt-account-more">
            <button
              type="button"
              className="tt-btn tt-btn-ghost tt-btn-sm"
              onClick={async () => {
                const ok = await confirm({
                  title: t("accounts.newCodeTitle"),
                  message: t("accounts.newCodeBody"),
                  confirmLabel: t("accounts.newCode"),
                });
                if (ok) await change({ action: "code" }, t("accounts.newCodeDone"));
              }}
            >
              {t("accounts.newCode")}
            </button>
            {!hasDebt && (
              <button
                type="button"
                className="tt-btn tt-btn-ghost tt-btn-sm tt-danger-text"
                onClick={async () => {
                  const ok = await confirm({
                    title: t("accounts.closeTitle", { name: account.name }),
                    message: t("accounts.closeBody"),
                    confirmLabel: t("accounts.close"),
                    danger: true,
                  });
                  if (ok) await change({ action: "close" }, t("accounts.closed"));
                }}
              >
                {t("accounts.close")}
              </button>
            )}
          </div>
        )}
      </Modal>
      {crediting && <AccountCreditDialog charge={crediting} currency={crediting.currency ?? currency}
        owed={balances.find(b => b.currency === (crediting.currency ?? currency))?.amount ?? 0}
        onClose={() => setCrediting(null)} onCredited={() => { setAttempt(n => n + 1); onChanged(); }} />}
      <SettleAccountDialog
        key={selected?.currency}
        open={Boolean(collecting)}
        onClose={() => setCollecting(null)}
        accountId={account.id}
        name={account.name}
        owed={selected?.amount ?? 0}
        currency={selected?.currency ?? currency}
        orderIds={(selected && statement?.openOrders?.[selected.currency]) || []}
        onRefresh={async () => {
          try {
            const res = await fetch(`/api/accounts?id=${account.id}`);
            if (!res.ok) throw new Error("Could not refresh the account");
            const data = await res.json();
            if (!data.statement) throw new Error("Could not read the refreshed account");
            setStatement(data.statement); onChanged();
          } catch (error) { setFailed(true); throw error; }
        }}
        onSettled={() => {
          setAttempt(n => n + 1);
          onChanged();
        }}
      />
    </>
  );
}
