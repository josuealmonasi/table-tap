"use client";

import { useRef, useState } from "react";
import { useT } from "@/lib/i18n/context";

export interface SaldoLoadRequest {
  code: string;
  amountCents: number;
  rail: "cash" | "terminal";
  terminalRef?: string;
  termsVersion: string;
}

export interface SaldoLoaded {
  amountCents: number;
  folio: number | string | null;
}

interface SaldoLoad {
  busy: boolean;
  /** Why it was refused; nothing was credited. */
  refusal: string | null;
  /** Sent with no answer: only the same request may go again. */
  unanswered: boolean;
  loaded: SaldoLoaded | null;
  send: (request: SaldoLoadRequest) => Promise<void>;
  again: () => Promise<void>;
}

/**
 * Refusals `saldo_till_load_v1` gives only after looking for the request's own
 * key: after a lost answer, they alone prove the first try credited nothing. A
 * login, rate-limit, switch or card refusal comes before that look-up.
 */
const NOTHING_CREDITED = new Set(["cap_load", "cap_balance", "cap_card_24h", "cap_venue_exposure", "cap_venue_24h", "cap_cashier",
  "shift", "shift_currency", "terminal_ref", "terminal_ref_used"]);

/**
 * Sends one till top-up at a time. The request carries the card's code, so it
 * is kept in memory only: never in storage, a log or a URL.
 */
export function useSaldoLoad(): SaldoLoad {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unanswered, setUnanswered] = useState(false);
  const [loaded, setLoaded] = useState<SaldoLoaded | null>(null);
  const sending = useRef(false);
  /** Word for word what was sent, its key included, until there is an answer. */
  const pending = useRef<string | null>(null);

  async function post(body: string, retry: boolean): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    pending.current = body;
    setBusy(true);
    setRefusal(null);
    try {
      const res = await fetch("/api/saldo/till-load", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      const answer = await res.json() as Partial<SaldoLoaded> & { error?: string; refusal?: string };
      // A server error may have come after the credit: the same key finds out.
      if (res.status >= 500) throw new Error("no certain answer");
      if (!res.ok && retry && !NOTHING_CREDITED.has(answer.refusal ?? "")) {
        setRefusal(answer.error ?? t("apiErr.generic"));
        return;
      }
      pending.current = null;
      setUnanswered(false);
      if (res.ok) setLoaded({ amountCents: Number(answer.amountCents), folio: answer.folio ?? null });
      else setRefusal(answer.error ?? t("apiErr.generic"));
    } catch {
      setUnanswered(true);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return {
    busy, refusal, unanswered, loaded,
    send: request => post(JSON.stringify({ ...request, key: crypto.randomUUID() }), false),
    again: async () => { if (pending.current) await post(pending.current, true); },
  };
}
