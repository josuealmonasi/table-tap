"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { percent } from "@/lib/costs/display";
import { MAX_RECIPE_LINES, MAX_RECIPE_QUANTITY, quantityRefusal, recipeLineKey, recipeQuantity } from "@/lib/costs/input";
import { unitMargin } from "@/lib/costs/margins";
import { recipeBook, unitCosts, type RecipeLine } from "@/lib/costs/recipe-cost";
import type { CostedItem } from "@/lib/costs/margins";
import { useDirty } from "@/hooks/useDirty";
import { useDirtyClose } from "@/hooks/useDirtyClose";
import { useCostsSend } from "@/hooks/useCostsSend";
import RecipeLineRow, { choiceOf, choiceValue, type DraftLine, type RecipeIngredient } from "./RecipeLineRow.react-component";
import RecipeIngredientForm from "./RecipeIngredientForm.react-component";
import { AddIcon } from "@/components/ui/icons.react-component";

interface RecipeDialogProps {
  product: CostedItem | null;
  ingredients: RecipeIngredient[];
  recipes: RecipeLine[];
  feeRate: number;
  taxPct: number;
  currency: string;
  onClose: () => void;
}

/** One product's recipe, edited as a whole and saved as a whole. */
export default function RecipeDialog({ product, onClose, ...rest }: RecipeDialogProps) {
  const t = useT();
  return (
    <Modal open={product !== null} onClose={onClose} maxWidth={560} title={product ? t("costs.recipeTitle", { name: product.name }) : ""}>
      {/* Keyed by the product, so each one opens on its own saved recipe. */}
      {product && <RecipeForm key={product.id} product={product} onClose={onClose} {...rest} />}
    </Modal>
  );
}

let nextKey = 0;
const draftOf = (line: RecipeLine): DraftLine => ({
  key: String(nextKey++),
  ingredientId: line.ingredient_id,
  quantity: String(line.quantity),
  when: line.mod_label && line.mod_option ? choiceValue(line.mod_label, line.mod_option) : "",
});

function RecipeForm({ product, ingredients: savedIngredients, recipes, feeRate, taxPct, currency, onClose }: Omit<RecipeDialogProps, "product"> & { product: CostedItem }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const send = useCostsSend();
  const [lines, setLines] = useState<DraftLine[]>(() => recipes.filter(r => r.item_id === product.id).map(draftOf));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<RecipeIngredient[]>([]);
  const [creatingFor, setCreatingFor] = useState<string | null>(null);
  const [ingredientDirty, setIngredientDirty] = useState(false);
  const [ingredientBusy, setIngredientBusy] = useState(false);
  const ingredients = [...savedIngredients, ...created.filter(i => !savedIngredients.some(saved => saved.id === i.id))];
  const showIngredientForm = creatingFor !== null || ingredients.length === 0;
  const dirty = useDirty(lines);
  const close = useDirtyClose(dirty || ingredientDirty, onClose, busy || ingredientBusy);
  const money = (n: number) => formatMoney(n, currency);
  const choices = useMemo(
    () => product.modifiers.flatMap(m => m.options.map(o => ({ value: choiceValue(m.label, o), label: `${m.label}: ${o}` }))),
    [product.modifiers],
  );

  const rows = lines.map(l => {
    const [label, option] = choiceOf(l.when) ?? [null, null];
    return { line: l, label, option, quantity: recipeQuantity(l.quantity), identity: recipeLineKey(l.ingredientId, label, option) };
  });
  const counts = new Map<string, number>();
  for (const { line, identity } of rows) {
    if (line.ingredientId) counts.set(identity, (counts.get(identity) ?? 0) + 1);
  }
  const rowErrors = rows.map(({ line, quantity, identity }, index) => {
    if (index >= MAX_RECIPE_LINES) return t("apiErr.recipeTooLong", { n: MAX_RECIPE_LINES });
    if (!line.ingredientId) return t("costs.recipeIngredientRequired");
    if (quantity === null) return t(quantityRefusal(line.quantity, "costs.recipeAmountRequired"), { max: MAX_RECIPE_QUANTITY });
    if ((counts.get(identity) ?? 0) > 1) return t("apiErr.recipeDuplicate");
    return null;
  });
  const atLimit = lines.length >= MAX_RECIPE_LINES;
  const canSave = !busy && ingredients.length > 0 && !rowErrors.some(Boolean);
  const recipe: RecipeLine[] = rows.flatMap(({ line, label, option, quantity }) => {
    if (!line.ingredientId || quantity === null) return [];
    return [{ item_id: product.id, ingredient_id: line.ingredientId, quantity, mod_label: label, mod_option: option }];
  });
  const preview = unitMargin(product, recipeBook(recipe), unitCosts(ingredients, currency), feeRate, taxPct);

  const update = (key: string, change: Partial<DraftLine>) =>
    setLines(ls => ls.map(l => (l.key === key ? { ...l, ...change } : l)));

  function addIngredient(ingredient: RecipeIngredient): void {
    setCreated(list => [...list, ingredient]);
    if (creatingFor !== null) update(creatingFor, { ingredientId: ingredient.id });
    else setLines(list => [...list, { key: String(nextKey++), ingredientId: ingredient.id, quantity: "", when: "" }]);
    setCreatingFor(null);
    setIngredientDirty(false);
    toast(t("costs.saved", { name: ingredient.name }));
    router.refresh();
  }

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError(null);
    const failed = await send("/api/costs/recipe", "PUT", {
      itemId: product.id,
      lines: rows.map(({ line, label, option }) => ({
        ingredientId: line.ingredientId, quantity: line.quantity, modLabel: label ?? undefined, modOption: option ?? undefined,
      })),
    });
    setBusy(false);
    if (failed) return setError(failed);
    toast(t("costs.recipeSaved"));
    onClose();
    router.refresh();
  }

  return (
    <div className="tt-prodform">
      <p className="tt-muted tt-costs-hint">
        {t("costs.recipePrice", { price: money(preview.price), net: money(preview.net) })}
      </p>
      <p className="tt-muted tt-costs-hint">{t("costs.recipeHint")}</p>
      {showIngredientForm ? (
        <RecipeIngredientForm currency={currency} onCreated={addIngredient} onBusyChange={setIngredientBusy}
          onDraftChange={setIngredientDirty} onCancel={() => {
            if (ingredients.length === 0) close();
            else {
              setCreatingFor(null);
              setIngredientDirty(false);
            }
          }} />
      ) : (
        <form className="tt-prodform" onSubmit={save}>
          {lines.length === 0 && <p className="tt-muted">{t("costs.recipeEmpty")}</p>}
          <ul className="tt-recipe-lines">
            {lines.map((l, index) => (
              <RecipeLineRow
                key={l.key}
                line={l}
                ingredients={ingredients}
                choices={choices}
                error={rowErrors[index]}
                onChange={change => update(l.key, change)}
                onRemove={() => setLines(ls => ls.filter(x => x.key !== l.key))}
                onCreate={() => setCreatingFor(l.key)}
              />
            ))}
          </ul>
          <button
            type="button"
            className="tt-btn tt-btn-outline tt-btn-sm"
            disabled={atLimit}
            onClick={() => setLines(ls => ls.length >= MAX_RECIPE_LINES ? ls : [...ls, { key: String(nextKey++), ingredientId: "", quantity: "", when: "" }])}
          >
            <AddIcon size={16} aria-hidden="true" />{t("costs.recipeAdd")}
          </button>
          {atLimit && <p className="tt-muted tt-costs-hint">{t("apiErr.recipeTooLong", { n: MAX_RECIPE_LINES })}</p>}
          {preview.cost !== null && preview.margin !== null && (
            <p className="tt-costs-preview" role="status">
              <strong>
                {t("costs.recipeCost", {
                  cost: money(preview.cost),
                  margin: money(preview.margin),
                  pct: preview.marginPct === null ? "—" : percent(preview.marginPct),
                })}
              </strong>
              <span className="tt-muted">{t("costs.recipeCostDefault")}</span>
            </p>
          )}
          {error && <p className="tt-field-error" role="alert">{error}</p>}
          <div className="tt-prodform-actions">
            <button type="submit" className="tt-btn tt-btn-primary" disabled={!canSave}>
              {busy ? t("common.saving") : t("common.save")}
            </button>
            <button type="button" className="tt-btn tt-btn-ghost" onClick={close}>{t("common.cancel")}</button>
          </div>
        </form>
      )}
    </div>
  );
}
