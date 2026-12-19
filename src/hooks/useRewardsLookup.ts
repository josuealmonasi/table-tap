"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/context";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { formatCode, normalizeCode } from "@/lib/loyalty/code";
import { forgetTopUp, takeReturn } from "@/lib/saldo/top-up-attempt";
import { forgetDeviceCard, forgetDeviceCode, readDeviceCard, rememberCard } from "@/lib/loyalty/device";
import type { CardStanding } from "@/components/rewards/RewardsCard.react-component";

export function useRewardsLookup() {
  const t = useT();
  const [code, setCode] = useState("");
  const [card, setCard] = useState<CardStanding | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveAgain, setSaveAgain] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const lookupVersion = useRef(0);
  const confirm = useConfirm();

  async function forget(): Promise<void> {
    const normal = card?.canDelete ? normalizeCode(card.face.printedCode) : null;
    if (!normal) return;
    const version = lookupVersion.current;
    const ok = await confirm({
      title: t("loyaltyOffer.forgetTitle"),
      message: t("loyaltyOffer.forgetBody"),
      confirmLabel: t("loyaltyOffer.forget"),
      danger: true,
    });
    if (!ok || version !== lookupVersion.current) return;
    setError(null);
    try {
      const res = await fetch("/api/rewards", cardRequest(normal, "DELETE"));
      const data = await res.json().catch(() => ({}));
      if (res.ok && card) {
        forgetDeviceCode(normal);
        if (data.forgotDevice) forgetDeviceCard(card.restaurant.id);
      }
      if (version !== lookupVersion.current) return;
      if (!res.ok) {
        setError(data.error ?? t("apiErr.generic"));
        return;
      }
      clearView();
      setCard(null);
      setCode("");
      setNotice(t("loyaltyOffer.forgotten"));
    } catch {
      if (version === lookupVersion.current) setError(t("done.networkError"));
    }
  }

  const look = useCallback(
    async (request: { code?: string; legacy?: string; view?: string; device?: string }, restore = false) => {
      const version = ++lookupVersion.current;
      setCard(null);
      setSaveAgain(false);
      setNotice(null);
      setError(null);
      if (request.code !== undefined && !normalizeCode(request.code)) {
        setBusy(false);
        setError(t("rewards.invalid"));
        return;
      }
      setBusy(true);
      const legacy = request.device ? readDeviceCard(request.device) : null;
      const migrate = legacy && "code" in legacy && request.device;
      const body = migrate ? { code: legacy.code, rememberFor: migrate } : request;
      try {
        const res = await fetch("/api/rewards", jsonRequest(body));
        const data = await res.json();
        if (version !== lookupVersion.current) return;
        if (!res.ok) {
          if (res.status === 404) {
            if (request.device) forgetDeviceCard(request.device);
            if (request.code) forgetDeviceCode(request.code);
            if (restore) clearView();
          }
          setError(data.error ?? t("apiErr.generic"));
          return;
        }
        if (migrate && data.remembered) rememberCard(migrate);
        if (typeof data.view === "string") replaceFragment(`v=${encodeURIComponent(data.view)}`);
        setCard(data as CardStanding);
      } catch {
        if (version === lookupVersion.current) setError(t("done.networkError"));
      } finally {
        if (version === lookupVersion.current) setBusy(false);
      }
    },
    [t],
  );

  async function showSave(): Promise<void> {
    setSaveAgain(true);
    setError(null);
    const normal = card?.canDelete ? normalizeCode(card.face.printedCode) : null;
    if (!normal) return;
    const version = lookupVersion.current;
    try {
      const res = await fetch("/api/rewards", cardRequest(normal, "PATCH"));
      const data = await res.json().catch(() => ({}));
      if (version === lookupVersion.current && (!res.ok || data.saved !== true)) {
        setError(data.error ?? t("apiErr.generic"));
      }
    } catch {
      if (version === lookupVersion.current) setError(t("done.networkError"));
    }
  }

  const another = useCallback(() => {
    ++lookupVersion.current;
    clearView();
    setBusy(false);
    setCard(null);
    setCode("");
    setSaveAgain(false);
    setError(null);
    setNotice(null);
  }, []);

  useEffect(() => {
    let active = true;
    function openCard(): void {
      if (!active) return;
      const params = new URLSearchParams(window.location.hash.slice(1));
      const codes = params.getAll("c");
      const legacy = params.getAll("legacy");
      const view = params.get("v");
      const device = params.get("device");
      if (codes.length || legacy.length) {
        clearView();
        if (legacy.length === 1 && !codes.length) void look({ legacy: legacy[0] });
        else {
          const normal = codes.length === 1 && !legacy.length ? normalizeCode(codes[0]) : null;
          setCode(normal ? formatCode(normal) : "");
          void look({ code: normal ?? "" });
        }
      } else if (view) void look({ view }, true);
      else if (device) void look({ device }, true);
      else if (window.location.hash === "") {
        // Back from Stripe: the address lost the card, this tab did not.
        const left = new URLSearchParams(window.location.search).get("saldo");
        if (left === "loaded") forgetTopUp();
        const kept = left ? takeReturn() : null;
        if (kept) void look({ view: kept }, true);
        else another();
      }
    }
    queueMicrotask(openCard);
    window.addEventListener("hashchange", openCard);
    return () => {
      active = false;
      window.removeEventListener("hashchange", openCard);
    };
  }, [another, look]);

  return {
    code, setCode, card, busy, error, notice, saveAgain, forget, showSave, another,
    submit: () => look({ code: normalizeCode(code) ?? "" }),
    /** The same card, read again. */
    reload: () => { if (card?.view) void look({ view: card.view }, true); },
  };
}

function replaceFragment(fragment: string): void {
  window.history.replaceState(null, "", window.location.pathname + window.location.search + (fragment ? `#${fragment}` : ""));
}

function clearView(): void {
  replaceFragment("");
}

function cardRequest(code: string, method: "PATCH" | "DELETE"): RequestInit {
  return jsonRequest({ code }, method);
}

function jsonRequest(body: object, method = "POST"): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}
