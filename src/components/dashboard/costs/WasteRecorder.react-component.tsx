"use client";

import FrozenWaste, { type FrozenWasteEntry } from "./FrozenWaste.react-component";
import WasteProductChoices from "./WasteProductChoices.react-component";
import type { Modifier } from "@/lib/types";
import type { Choices } from "@/lib/costs/recipe-cost";
import { satisfiesRequired } from "@/lib/modifiers";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { formatMoney } from "@/lib/format";
import { amount, fromShown, inShown } from "@/lib/costs/display";
import { decimal, dishCount, MAX_RECIPE_QUANTITY, quantityRefusal, recipeQuantity, type IngredientUnit } from "@/lib/costs/input";
import { PRODUCT_ONLY_REASONS, WASTE_REASONS, type WasteReason } from "@/lib/costs/usage";
import PendingAttempt from "@/components/ui/PendingAttempt.react-component";
import { useCostsSend } from "@/hooks/useCostsSend";
import { useWhen } from "@/hooks/useWhen";

export interface WasteChoice {
  kind: "ingredient" | "product";
  id: string;
  label: string;
  unit: IngredientUnit;
  modifiers?: Modifier[];
  extras?: { id: string; label: string }[];
}

export interface TodayEntry {
  id: string;
  name: string;
  ingredient_id: string | null;
  quantity: number;
  reason: WasteReason;
  recorded_by: string;
  created_at: string;
  /** Null for the team, who are not shown what it cost. */
  cost: number | null;
}

interface WasteRecorderProps {
  storageKey?: string;
  choices: WasteChoice[];
  today: TodayEntry[];
  canSeeCost: boolean;
  currency: string;
  timeZone: string;
}

export default function WasteRecorder({ choices, today, canSeeCost, currency, timeZone, storageKey }: WasteRecorderProps) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const send = useCostsSend(true, storageKey);
  const when = useWhen(timeZone);
  const pending = send.pending();
  const [reviewedChoices, setReviewedChoices] = useState(choices);
  if (!pending && reviewedChoices !== choices) setReviewedChoices(choices);
  const formChoices = pending ? reviewedChoices : choices;
  const [picked, setPicked] = useState("");
  const [mods, setMods] = useState<Choices>({});
  const [extraIds, setExtraIds] = useState<string[]>([]);
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState<WasteReason | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const frozen = send.frozen<FrozenWasteEntry>();
  const selected = frozen ? (frozen.ingredientId ? `ingredient:${frozen.ingredientId}` : `product:${frozen.itemId}`) : picked;
  const choice = formChoices.find(c => `${c.kind}:${c.id}` === selected) ?? null;
  const ingredientLimit = choice?.kind === "ingredient" ? inShown(MAX_RECIPE_QUANTITY, choice.unit) : null;
  const shownUnit = choice ? t(`costs.unitShort.${ingredientLimit?.unit ?? "pza"}`) : "";
  const typed = ingredientLimit ? decimal(quantity, ingredientLimit.amount, 3) : null;
  const validQuantity = choice?.kind === "ingredient"
    ? typed !== null && recipeQuantity(fromShown(typed, choice.unit)) !== null
    : dishCount(quantity) !== null;
  const quantityHint = ingredientLimit
    ? t(quantityRefusal(quantity, "waste.ingredientQuantityHint"), { max: amount(ingredientLimit.amount), unit: shownUnit })
    : t("waste.dishQuantityHint", { max: amount(MAX_RECIPE_QUANTITY) });
  const quantityInvalid = quantity.trim() !== "" && !validQuantity;
  const canSave = !busy && (pending || Boolean(choice && validQuantity && reason && satisfiesRequired(choice.modifiers ?? [], mods)));
  const unitOf = new Map(choices.filter(c => c.kind === "ingredient").map(c => [c.id, c.unit]));

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError(null);
    const sent = choice?.kind === "ingredient" && typed !== null ? fromShown(typed, choice.unit) : quantity;
    const failed = await send("/api/costs/waste", "POST", frozen ?? {
      [choice?.kind === "ingredient" ? "ingredientId" : "itemId"]: choice?.id, quantity: sent, reason, note: note.trim() || undefined,
      ...(choice?.kind === "product" ? { mods, extras: extraIds } : {}),
    });
    setBusy(false);
    if (failed) return setError(failed);
    if (choice) toast(t("waste.saved", { name: choice.label }));
    setPicked("");
    setMods({});
    setExtraIds([]);
    setQuantity("");
    setReason(null);
    setNote("");
    router.refresh();
  }

  const quantityOf = (e: TodayEntry) => {
    const unit = e.ingredient_id ? unitOf.get(e.ingredient_id) : undefined;
    if (!unit) return `${amount(e.quantity)} ${t("costs.unitShort.pza")}`;
    const shown = inShown(e.quantity, unit);
    return `${amount(shown.amount)} ${t(`costs.unitShort.${shown.unit}`)}`;
  };

  return (
    <>
      <section className="tt-section">
        <form className="tt-waste-form" onSubmit={e => void save(e)}>
          {send.unconfirmed() && <PendingAttempt message={t("pending.waste")} busy={busy} onDiscard={send.discard} />}
          {frozen ? (
            <FrozenWaste entry={frozen} choice={choice} />
          ) : (
            <>
              <label className="tt-field">
                <span className="tt-mod-label">{t("waste.what")}</span>
                <select disabled={busy} className="tt-input" value={picked} onChange={e => {
                  setPicked(e.target.value); setMods({}); setExtraIds([]);
                  if (e.target.value.startsWith("ingredient:") && reason && PRODUCT_ONLY_REASONS.includes(reason)) setReason(null);
                }} required>
                  <option value="">{t("waste.choose")}</option>
                  <optgroup label={t("waste.ingredients")}>
                    {formChoices.filter(c => c.kind === "ingredient").map(c => <option key={c.id} value={`ingredient:${c.id}`}>{c.label}</option>)}
                  </optgroup>
                  <optgroup label={t("waste.products")}>
                    {formChoices.filter(c => c.kind === "product").map(c => <option key={c.id} value={`product:${c.id}`}>{c.label}</option>)}
                  </optgroup>
                </select>
              </label>
              {choice?.kind === "product" && ((choice.modifiers?.length ?? 0) > 0 || (choice.extras?.length ?? 0) > 0) && (
                <WasteProductChoices modifiers={choice.modifiers ?? []} extras={choice.extras ?? []} mods={mods} extraIds={extraIds}
                  disabled={busy} onMods={setMods} onExtras={setExtraIds} />
              )}
              <label className="tt-field">
                <span className="tt-mod-label">{t("waste.quantity")}</span>
                <span className="tt-costs-count-input">
                  <input disabled={busy} className="tt-input" inputMode={choice?.kind === "product" ? "numeric" : "decimal"}
                    value={quantity} onChange={e => setQuantity(e.target.value)} required
                    aria-invalid={Boolean(choice && quantityInvalid)} aria-describedby={choice ? "waste-quantity-hint" : undefined} />
                  <span className="tt-muted">{shownUnit}</span>
                </span>
                {choice && <span id="waste-quantity-hint" className={quantityInvalid ? "tt-field-error" : "tt-muted tt-costs-hint"}>{quantityHint}</span>}
              </label>
              <fieldset className="tt-field tt-waste-reasons">
                <legend className="tt-mod-label">{t("waste.why")}</legend>
                <div className="tt-station-filter" role="radiogroup" aria-label={t("waste.why")}>
                  {/* An ingredient never left the kitchen, so it cannot be sent back. */}
                  {WASTE_REASONS.filter(r => !selected.startsWith("ingredient:") || !PRODUCT_ONLY_REASONS.includes(r)).map(r => (
                    <button type="button" disabled={busy} key={r} role="radio" aria-checked={reason === r}
                      className={`tt-chip${reason === r ? " tt-chip-on" : ""}`} onClick={() => setReason(r)}>
                      {t(`costs.reason.${r}`)}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="tt-field">
                <span className="tt-mod-label">{t("waste.note")} <span className="tt-muted">{t("common.optional")}</span></span>
                <input disabled={busy} className="tt-input" value={note} onChange={e => setNote(e.target.value)} maxLength={140} />
              </label>
            </>
          )}
          <p className="tt-muted tt-costs-hint">{t("waste.stockNote")}</p>
          {error && <p className="tt-field-error" role="alert">{error}</p>}
          <div>
            <button type="submit" className="tt-btn tt-btn-primary" formNoValidate={pending} disabled={!canSave}>
              {busy ? t("common.saving") : pending ? t("pending.sendAgain") : t("waste.save")}
            </button>
          </div>
        </form>
      </section>
      <section className="tt-section">
        <h2 className="tt-costs-heading">{t("waste.today")}</h2>
        {today.length === 0 ? (
          <p className="tt-muted">{t("waste.todayEmpty")}</p>
        ) : (
          <ul className="tt-costs-products">
            {today.map(e => (
              <li key={e.id} className="tt-costs-entry">
                <span className="tt-costs-product-name">{e.name}</span>
                {canSeeCost && <span className="tt-costs-margin">{e.cost === null ? t("costs.wasteNoCost") : formatMoney(e.cost, currency)}</span>}
                <span className="tt-costs-product-meta tt-muted">
                  {quantityOf(e)} · {t(`costs.reason.${e.reason}`)} · {e.recorded_by} · {when(e.created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
