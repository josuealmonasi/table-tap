"use client";

import { useRef, useState, type FormEvent } from "react";
import { useT } from "@/lib/i18n/context";
import { INGREDIENT_UNITS, ingredientName, packPrice, packSize, packUnitsFor, quantityRefusal, type IngredientUnit, type PackUnit } from "@/lib/costs/input";
import type { RecipeIngredient } from "./RecipeLineRow.react-component";

interface RecipeIngredientFormProps {
  currency: string;
  onCreated: (ingredient: RecipeIngredient) => void;
  onCancel: () => void;
  onDraftChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
}

export default function RecipeIngredientForm({ currency, onCreated, onCancel, onDraftChange, onBusyChange }: RecipeIngredientFormProps) {
  const t = useT();
  const [name, setName] = useState("");
  const [unit, setUnit] = useState<IngredientUnit>("g");
  const [size, setSize] = useState("");
  const [packUnit, setPackUnit] = useState<PackUnit>("kg");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (inFlight.current) return;
    const cleanName = ingredientName(name);
    const baseSize = packSize(size, packUnit, unit);
    const cost = packPrice(price);
    if (!cleanName) return setError(t("apiErr.ingredientName"));
    if (baseSize === null) return setError(t(quantityRefusal(size, "apiErr.packSize")));
    if (cost === null) return setError(t("apiErr.packPrice"));
    inFlight.current = true;
    setBusy(true);
    onBusyChange(true);
    setError(null);
    try {
      const response = await fetch("/api/costs/ingredients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: cleanName, unit, packSize: size, packUnit, packPrice: price }),
      });
      const data = await response.json();
      if (!response.ok || typeof data.id !== "string") {
        setError(typeof data.error === "string" ? data.error : t("apiErr.generic"));
        return;
      }
      onCreated({ id: data.id, name: cleanName, unit, unit_cost: cost / baseSize, currency });
    } catch {
      setError(t("done.networkError"));
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  return (
    <form className="tt-prodform" onSubmit={save} onChange={() => onDraftChange(true)}>
      <strong>{t("costs.newIngredient")}</strong>
      <label className="tt-field">
        <span className="tt-mod-label">{t("costs.name")}</span>
        <input className="tt-input" value={name} onChange={e => setName(e.target.value)} maxLength={80} autoFocus required />
      </label>
      <label className="tt-field">
        <span className="tt-mod-label">{t("costs.unit")}</span>
        <select className="tt-input" value={unit} onChange={e => {
          const next = e.target.value as IngredientUnit;
          setUnit(next);
          setPackUnit(packUnitsFor(next)[0]);
        }}>
          {INGREDIENT_UNITS.map(u => <option key={u} value={u}>{t(`costs.unitName.${u}`)}</option>)}
        </select>
        <span className="tt-muted tt-costs-hint">{t("costs.unitFixed")}</span>
      </label>
      <div className="tt-costs-pack">
        <label className="tt-field">
          <span className="tt-mod-label">{t("costs.packSize")}</span>
          <input className="tt-input" inputMode="decimal" value={size} onChange={e => setSize(e.target.value)} required />
        </label>
        <label className="tt-field">
          <span className="tt-mod-label">{t("costs.packUnit")}</span>
          <select className="tt-input" value={packUnit} onChange={e => setPackUnit(e.target.value as PackUnit)}>
            {packUnitsFor(unit).map(u => <option key={u} value={u}>{t(`costs.unitShort.${u}`)}</option>)}
          </select>
        </label>
      </div>
      <label className="tt-field">
        <span className="tt-mod-label">{t("costs.packPriceLabel")}</span>
        <input className="tt-input" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} required />
      </label>
      {error && <p className="tt-field-error" role="alert">{error}</p>}
      <div className="tt-prodform-actions">
        <button type="submit" className="tt-btn tt-btn-primary" disabled={busy || !name.trim() || !size || !price}>
          {busy ? t("common.saving") : t("costs.createRecipeIngredient")}
        </button>
        <button type="button" className="tt-btn tt-btn-ghost" onClick={onCancel} disabled={busy}>{t("common.cancel")}</button>
      </div>
    </form>
  );
}
