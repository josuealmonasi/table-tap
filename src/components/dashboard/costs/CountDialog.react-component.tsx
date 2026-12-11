"use client";

import { useRef, useState } from "react";
import { useRetryIntent } from "@/hooks/useRetryIntent";
import { useRouter } from "next/navigation";
import PendingAttempt from "@/components/ui/PendingAttempt.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { amount, fromShown, inShown } from "@/lib/costs/display";
import { decimal } from "@/lib/costs/input";
import type { StockIngredient } from "@/lib/costs/stock-server";
import { matchesIngredient } from "./stock-search";

interface CountDialogProps {
  open: boolean;
  storageKey?: string;
  ingredients: StockIngredient[];
  currency: string;
  onClose: () => void;
}

interface CountResult {
  ingredientId: string;
  counted: number;
  expected: number | null;
}

/**
 * Counting the shelf. Nothing but the names and an empty box each: the
 * expected figures come back only once the count is saved, and then the
 * count stands — like the drawer's, a count made after seeing the answer is
 * not a count. Typed in kg, l or pieces, the way a shelf is counted.
 */
export default function CountDialog({ open, onClose, storageKey, ...rest }: CountDialogProps) {
  const t = useT();
  const attempt = useRetryIntent(storageKey);
  const [reviewedIngredients, setReviewedIngredients] = useState(rest.ingredients);
  if (!attempt.pending() && reviewedIngredients !== rest.ingredients) setReviewedIngredients(rest.ingredients);
  return (
    <Modal open={open} onClose={onClose} maxWidth={520} title={t("costs.countTitle")}>
      {open && <CountForm attempt={attempt} onClose={onClose} {...rest} ingredients={attempt.pending() ? reviewedIngredients : rest.ingredients} />}
    </Modal>
  );
}

function CountForm({ ingredients, onClose, attempt }: Omit<CountDialogProps, "open" | "storageKey"> & { attempt: ReturnType<typeof useRetryIntent> }) {
  const t = useT();
  const router = useRouter();
  const inFlight = useRef(false);
  const frozen = attempt.frozen<{ counts: { ingredientId: string; counted: number | string }[] }>();
  const pending = attempt.pending();
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(
    (frozen?.counts ?? []).map(c => {
      const ingredient = ingredients.find(i => i.id === c.ingredientId);
      const value = typeof c.counted === "number" && ingredient ? inShown(c.counted, ingredient.unit).amount : c.counted;
      return [c.ingredientId, String(value)];
    }),
  ));
  const [results, setResults] = useState<CountResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  // A typed count stays in sight and in the payload when the search changes.
  const visible = ingredients.filter(i => matchesIngredient(i, search) || (typed[i.id] ?? "") !== "");
  const byId = new Map(ingredients.map(i => [i.id, i]));
  const label = (n: number, unit: StockIngredient["unit"]) => {
    const shown = inShown(n, unit);
    return `${amount(shown.amount)} ${t(`costs.unitShort.${shown.unit}`)}`;
  };

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (inFlight.current || attempt.sending()) return;
    const counts = frozen?.counts ?? Object.entries(typed)
      .filter(([, v]) => v.trim() !== "")
      .map(([ingredientId, v]) => {
        const shown = decimal(v, 10_000_000, 3);
        return { ingredientId, counted: shown === null ? v : fromShown(shown, byId.get(ingredientId)!.unit) };
      });
    if (counts.length === 0 && !attempt.pending()) return setError(t("costs.countNothing"));
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/costs/counts", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: attempt.body({ counts }),
      });
      const data = await res.json();
      if ((res.ok && Array.isArray(data.results)) || (!res.ok && attempt.settles(res.status))) attempt.clear();
      if (!res.ok) return setError(typeof data.error === "string" ? data.error : t("apiErr.generic"));
      if (!Array.isArray(data.results)) throw new Error("Missing count result");
      setResults(data.results);
      router.refresh();
    } catch {
      setError(t("done.networkError"));
    } finally {
      inFlight.current = false;
      attempt.ended();
      setBusy(false);
    }
  }

  if (results) {
    return (
      <div className="tt-prodform">
        <h3 className="tt-costs-heading">{t("costs.countResults")}</h3>
        <ul className="tt-costs-count-results">
          {results.map(r => {
            const i = byId.get(r.ingredientId);
            if (!i) return null;
            const diff = r.expected === null ? null : r.counted - r.expected;
            return (
              <li key={r.ingredientId}>
                <strong>{i.name}</strong>
                <span className={diff !== null && diff < -0.0005 ? "tt-costs-loss" : "tt-muted"}>
                  {diff === null
                    ? t("costs.countFirst")
                    : Math.abs(diff) < 0.0005
                      ? t("costs.countMatch")
                      : t(diff < 0 ? "costs.countShort" : "costs.countOver", {
                          amount: label(Math.abs(diff), i.unit),
                          cost: formatMoney(Math.abs(diff) * i.unit_cost, i.currency),
                        })}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="tt-prodform-actions">
          <button type="button" className="tt-btn tt-btn-primary" onClick={onClose}>{t("costs.countDone")}</button>
        </div>
      </div>
    );
  }

  return (
    <form className="tt-prodform" onSubmit={e => void save(e)}>
      <p className="tt-muted tt-costs-hint">{t("costs.countHint")}</p>
      {attempt.unconfirmed() && <PendingAttempt message={t("pending.count")} busy={busy} onDiscard={() => { if (!inFlight.current) attempt.clear(); }} />}
      {ingredients.length > 1 && <input type="search" className="tt-input" disabled={busy || pending}
        aria-label={t("stockSearch.search")} placeholder={t("stockSearch.search")}
        value={search} onChange={e => setSearch(e.target.value)} />}
      {visible.length === 0 && <p className="tt-muted">{t("stockSearch.empty")}</p>}
      <ul className="tt-costs-count-list">
        {visible.map(i => {
          const unit = inShown(0, i.unit).unit;
          return (
            <li key={i.id}>
              <label className="tt-costs-count-row">
                <span>{i.name}</span>
                <span className="tt-costs-count-input">
                  <input disabled={busy || pending} className="tt-input" inputMode="decimal" value={typed[i.id] ?? ""}
                    onChange={e => setTyped(v => ({ ...v, [i.id]: e.target.value }))} />
                  <span className="tt-muted">{t(`costs.unitShort.${unit}`)}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {error && <p className="tt-field-error" role="alert">{error}</p>}
      <div className="tt-prodform-actions">
        <button type="submit" className="tt-btn tt-btn-primary" disabled={busy}>
          {busy ? t("common.saving") : pending ? t("pending.sendAgain") : t("costs.countSave")}
        </button>
        <button type="button" className="tt-btn tt-btn-ghost" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    </form>
  );
}
