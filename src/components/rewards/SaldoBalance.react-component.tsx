"use client";

import { useState } from "react";
import type { SaldoTerms } from "@/components/dashboard/SaldoLoadDialog.react-component";
import { useSaldoTopUp } from "@/hooks/useSaldoTopUp";
import { formatMoney } from "@/lib/format";
import { useT } from "@/lib/i18n/context";
import type { CardSaldo } from "@/lib/saldo/card-balance";
import { centsFrom } from "@/lib/saldo/typed-amount";

interface SaldoBalanceProps {
  saldo: CardSaldo;
  restaurantId: string;
  code: string;
  view?: string;
  terms: SaldoTerms;
  onReload: () => void;
}

const QUICK = [10000, 20000, 50000];

/** What the card holds at this restaurant, and a top-up paid on Stripe's page. */
export default function SaldoBalance({ saldo, restaurantId, code, view, terms, onReload }: SaldoBalanceProps) {
  const t = useT();
  const { busy, problem, pay } = useSaldoTopUp(onReload);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [accepted, setAccepted] = useState(false);
  const cents = centsFrom(typed);
  const money = (value: number): string => formatMoney(value / 100, "MXN");

  return (
    <section className="tt-saldo-spend tt-card-saldo" aria-labelledby="card-saldo-title">
      <h2 id="card-saldo-title" className="tt-rewards-history-title tt-m-0">{t("cardSaldo.title")}</h2>
      {saldo.availableCents !== null && <p><strong>{money(saldo.availableCents)}</strong></p>}
      {saldo.frozen && <p role="status">{t("cardSaldo.frozen")}</p>}
      {saldo.lastTopup && (
        <p className="tt-muted tt-text-13">
          {t("cardSaldo.folio", { folio: String(saldo.lastTopup.folio), amount: money(saldo.lastTopup.amountCents) })}
        </p>
      )}
      {!saldo.frozen && <p className="tt-muted tt-text-13">{t("cardSaldo.bearer")}</p>}
      {saldo.canTopUp && !open && (
        <button type="button" className="tt-btn tt-btn-outline tt-w-full" onClick={() => setOpen(true)}>{t("cardSaldo.open")}</button>
      )}
      {saldo.canTopUp && open && (
        <form className="tt-saldo-spend" onSubmit={e => {
          e.preventDefault();
          if (cents !== null) void pay({ restaurantId, code, amountCents: cents, termsVersion: terms.version, view });
        }}>
          <label className="tt-field" htmlFor="card-saldo-amount">
            {t("saldoLoad.amount")}
            <input id="card-saldo-amount" className="tt-input" inputMode="decimal" autoComplete="off" value={typed} disabled={busy}
              onChange={e => setTyped(e.target.value)} />
          </label>
          <div className="tt-flex tt-gap-2 tt-flex-wrap">
            {QUICK.map(value => (
              <button key={value} type="button" className="tt-btn tt-btn-outline tt-btn-sm" disabled={busy} onClick={() => setTyped(String(value / 100))}>
                {money(value)}
              </button>
            ))}
          </div>
          <div className="tt-saldo-terms" tabIndex={0} role="region" aria-label={t("saldoLoad.terms")}>{terms.text}</div>
          <label className="tt-check">
            <input type="checkbox" checked={accepted} disabled={busy} onChange={e => setAccepted(e.target.checked)} />
            <span>{t("cardSaldo.accept")}</span>
          </label>
          {problem && <p role="alert" className="tt-field-error">{problem}</p>}
          <button type="submit" className="tt-btn tt-btn-primary tt-w-full" disabled={busy || !accepted || cents === null || cents < 100}>
            {busy ? t("common.loading") : t("cardSaldo.pay", { amount: money(cents ?? 0) })}
          </button>
        </form>
      )}
    </section>
  );
}
