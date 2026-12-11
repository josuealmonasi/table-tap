"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { formatMoney } from "@/lib/format";
import { amount, perShownUnit } from "@/lib/costs/display";
import { packLabel } from "@/lib/costs/input";
import type { Ingredient, RecipeLine } from "@/lib/costs/recipe-cost";
import { useCostsSend } from "@/hooks/useCostsSend";
import IngredientDialog from "./IngredientDialog.react-component";
import { SEP } from "@/lib/separator";
import { AddIcon } from "@/components/ui/icons.react-component";

interface IngredientsPanelProps {
  ingredients: Ingredient[];
  recipes: RecipeLine[];
  currency: string;
}

async function readUnitLock(path: string): Promise<{ unitLocked: boolean }> {
  try {
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok) throw new Error(`Ingredient unit request returned ${response.status}`);
    return await response.json();
  } catch (cause) {
    throw new Error("Could not read the ingredient unit", { cause });
  }
}

/** What the restaurant buys, each in the pack it comes in, and how many recipes use it. */
export default function IngredientsPanel({ ingredients, recipes, currency }: IngredientsPanelProps) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const router = useRouter();
  const send = useCostsSend();
  // "new", an ingredient's id, or nothing open.
  const [open, setOpen] = useState<string | null>(null);
  const usedIn = useMemo(() => {
    const items = new Map<string, Set<string>>();
    for (const r of recipes) items.set(r.ingredient_id, (items.get(r.ingredient_id) ?? new Set()).add(r.item_id));
    return items;
  }, [recipes]);
  const editing = ingredients.find(i => i.id === open) ?? null;
  const { data: unitLock, error: unitLockError, isValidating } = useSWR(
    editing ? `/api/costs/ingredients?id=${encodeURIComponent(editing.id)}` : null,
    readUnitLock,
    { revalidateOnFocus: false, revalidateOnReconnect: false, dedupingInterval: 0 },
  );

  // The edit dialog closes before the confirmation opens: two dialogs at once
  // fight over the keyboard and take two Escapes to leave.
  async function archive(ingredient: Ingredient): Promise<void> {
    setOpen(null);
    const ok = await confirm({
      title: t("costs.archiveConfirm", { name: ingredient.name }),
      confirmLabel: t("costs.archive"),
      danger: true,
    });
    if (!ok) return;
    const failed = await send("/api/costs/ingredients", "DELETE", { id: ingredient.id });
    toast(failed ?? t("costs.archived", { name: ingredient.name }), failed ? "error" : undefined);
    if (!failed) router.refresh();
  }

  return (
    <section className="tt-section">
      <div className="tt-section-head">
        <h2 className="tt-costs-heading">{t("costs.ingredientsTitle")}</h2>
        <button type="button" className="tt-btn tt-btn-primary tt-btn-sm" onClick={() => setOpen("new")}>
          <AddIcon size={16} aria-hidden="true" />{t("costs.addIngredient")}
        </button>
      </div>
      <p className="tt-muted tt-costs-hint">{t("costs.ingredientsHint")}</p>
      {ingredients.length === 0 ? (
        <p className="tt-muted">{t("costs.ingredientsEmpty")}</p>
      ) : (
        <ul className="tt-costs-products">
          {ingredients.map(i => {
            const pack = packLabel(i.pack_size, i.unit);
            const shown = perShownUnit(i.unit_cost, i.unit);
            const n = usedIn.get(i.id)?.size ?? 0;
            return (
              <li key={i.id}>
                <button type="button" className="tt-costs-product" onClick={() => setOpen(i.id)}>
                  <span className="tt-costs-product-name">{i.name}</span>
                  <span className="tt-costs-margin">
                    {t("costs.unitCostLine", { cost: formatMoney(shown.amount, i.currency), unit: t(`costs.unitShort.${shown.unit}`) })}
                  </span>
                  <span className="tt-costs-product-meta tt-muted">
                    {t("costs.packLine", { size: amount(pack.size), unit: t(`costs.unitShort.${pack.unit}`), price: formatMoney(i.pack_price, i.currency) })}
                    {i.currency !== currency && <>{SEP}<span className="tt-costs-chip">{t("costs.otherCurrency", { currency: i.currency })}</span></>}
                    {i.supplier && `${SEP}${i.supplier}`}
                    {SEP}
                    {n === 0 ? t("costs.notUsed") : n === 1 ? t("costs.usedInOne") : t("costs.usedInMany", { n })}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {editing && !unitLock && (
        unitLockError
          ? <p className="tt-field-error" role="alert">{t("apiErr.generic")}</p>
          : <p className="tt-muted" role="status">{t("common.loading")}</p>
      )}
      <IngredientDialog
        open={open === "new" || Boolean(editing && unitLock && !isValidating)}
        ingredient={open === "new" ? null : editing}
        unitLocked={unitLock?.unitLocked ?? false}
        currency={currency}
        onClose={() => setOpen(null)}
        onArchive={ingredient => void archive(ingredient)}
      />
    </section>
  );
}
