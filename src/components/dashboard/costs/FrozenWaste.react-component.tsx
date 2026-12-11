"use client";

import { inShown } from "@/lib/costs/display";
import type { Choices } from "@/lib/costs/recipe-cost";
import type { WasteReason } from "@/lib/costs/usage";
import { useT } from "@/lib/i18n/context";
import type { WasteChoice } from "./WasteRecorder.react-component";

export interface FrozenWasteEntry {
  ingredientId?: string;
  itemId?: string;
  quantity: number | string;
  reason: WasteReason;
  note?: string;
  mods?: Choices;
  extras?: string[];
}

interface FrozenWasteProps {
  entry: FrozenWasteEntry;
  choice: WasteChoice | null;
}

export default function FrozenWaste({ entry, choice }: FrozenWasteProps) {
  const t = useT();
  const shown = choice?.kind === "ingredient"
    ? inShown(typeof entry.quantity === "number" ? entry.quantity : 0, choice.unit) : null;
  const quantity = shown && typeof entry.quantity === "number" ? shown.amount : entry.quantity;
  return (
    <dl className="tt-field">
      <dt className="tt-mod-label">{t("waste.what")}</dt>
      <dd>{choice?.label ?? entry.ingredientId ?? entry.itemId}</dd>
      <dt className="tt-mod-label">{t("waste.quantity")}</dt>
      <dd>{quantity} {choice && t(`costs.unitShort.${shown?.unit ?? "pza"}`)}</dd>
      <dt className="tt-mod-label">{t("waste.why")}</dt>
      <dd>{t(`costs.reason.${entry.reason}`)}</dd>
      {entry.note && <div><dt className="tt-mod-label">{t("waste.note")}</dt><dd>{entry.note}</dd></div>}
      {Object.entries(entry.mods ?? {}).map(([label, value]) => (
        <div key={label}><dt className="tt-mod-label">{label}</dt><dd>{Array.isArray(value) ? value.join(", ") : value}</dd></div>
      ))}
      {entry.extras && entry.extras.length > 0 && (
        <div>
          <dt className="tt-mod-label">{t("waste.extras")}</dt>
          <dd>{entry.extras.map(id => choice?.extras?.find(extra => extra.id === id)?.label ?? id).join(", ")}</dd>
        </div>
      )}
    </dl>
  );
}
