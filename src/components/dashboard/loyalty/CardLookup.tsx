"use client";

import { useRef, useState } from "react";
import { useT } from "@/lib/i18n/context";
import { useQrCamera } from "@/hooks/useQrCamera";
import ScanButton from "@/components/ui/ScanButton";
import { codeFromScan, normalizeCode } from "@/lib/loyalty/code";
import CardLookupResult, { type LookedUp } from "./CardLookupResult";

interface CardLookupProps {
  /** The program is on, so the card can be stamped here. A reward already
   *  earned is redeemed from here either way. */
  active: boolean;
  /** Support's view of a card: see `CardLookupResult`. */
  support?: boolean;
}

/**
 * Any of this restaurant's cards, found by its code — typed, or read off the
 * diner's phone with the camera. Typing twelve characters from a screen held
 * out across a counter is the slow way, and it was the only one this page had.
 */
export default function CardLookup({ active, support = false }: CardLookupProps) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const [result, setResult] = useState<{ code: string; card: LookedUp } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const found = useRef<string | null>(null);

  async function look(code: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/loyalty/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (!res.ok) {
        setResult(null);
        setError(data.error ?? t("apiErr.generic"));
      } else {
        setResult({ code, card: data as LookedUp });
        setTyped(current => normalizeCode(current) === code ? "" : current);
      }
    } catch {
      setError(t("done.networkError"));
    } finally {
      setBusy(false);
    }
  }

  const { videoRef, problem, setProblem } = useQrCamera(
    scanning,
    raw => {
      found.current = codeFromScan(raw);
      return found.current ? "taken" : "keep-looking";
    },
    () => {
      const code = found.current;
      found.current = null;
      setScanning(false);
      if (code) void look(code);
    },
    t("loyalty.noCamera"),
  );

  const code = normalizeCode(typed);

  function clearDeleted(code: string): void {
    setResult(current => current?.code === code ? null : current);
  }

  return (
    <section className="tt-section">
      <div className="tt-section-head">
        <h2 className="tt-serif" style={{ margin: 0 }}>{t("loyaltyAdmin.lookupTitle")}</h2>
      </div>
      <form
        className="tt-stamp-type-row"
        onSubmit={e => {
          e.preventDefault();
          if (code) void look(code);
        }}
      >
        <input
          className="tt-input tt-rewards-code"
          value={typed}
          onChange={e => setTyped(e.target.value)}
          placeholder="K7QM-3XW9-TB4R"
          aria-label={t("rewards.codeLabel")}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="tt-btn tt-btn-primary tt-btn-sm" disabled={!code || busy}>
          {t("loyaltyAdmin.lookup")}
        </button>
      </form>
      <div className="tt-loyalty-actions">
        <ScanButton
          label={scanning ? t("loyaltyAdmin.closeCamera") : t("loyaltyAdmin.scan")}
          expanded={scanning}
          onClick={() => {
            setProblem(null);
            setScanning(s => !s);
          }}
        />
      </div>
      {scanning && (
        problem
          ? <p className="tt-muted" style={{ fontSize: 13 }}>{problem}</p>
          : (
            <>
              <p className="tt-muted" style={{ fontSize: 13, margin: "var(--tt-space-2) 0" }}>{t("loyaltyAdmin.scanning")}</p>
              <video ref={videoRef} className="tt-scan-view" muted playsInline />
            </>
          )
      )}
      {error && <p className="tt-field-error" role="alert">{error}</p>}

      {!result && !error && !scanning && <p className="tt-muted" style={{ fontSize: 13 }}>{t("loyaltyAdmin.lookupHint")}</p>}
      {result && <CardLookupResult key={result.code} code={result.code} card={result.card}
        active={active} onChanged={look} onDeleted={clearDeleted} support={support} />}
    </section>
  );
}
