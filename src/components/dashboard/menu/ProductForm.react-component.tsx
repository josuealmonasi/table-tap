"use client";

import { useState } from "react";
import type { MenuItem, Modifier } from "@/lib/types";
import type { ProductInput } from "@/hooks/useMenuEditor";
import { useT } from "@/lib/i18n/context";
import { cleanModifiers, duplicateModifierLabels } from "@/lib/clean-modifiers";
import { useDirtyClose } from "@/hooks/useDirtyClose";
import { useDirty } from "@/hooks/useDirty";
import IconPicker from "./IconPicker.react-component";
import ModifiersEditor from "./ModifiersEditor.react-component";
import DishPhotoField from "./DishPhotoField.react-component";
import ProductStockFields from "./ProductStockFields.react-component";
import { isProductStock } from "@/lib/product-stock";
import ProductChips from "./ProductChips.react-component";

interface ProductFormProps {
  /** Photos are stored under the restaurant's own folder, which is what the
   *  storage policy checks — so the form has to know which restaurant. */
  restaurantId: string;
  /** The product being edited; omit to add a new one. */
  initial?: Partial<MenuItem>;
  /** Whether the plan includes counting stock. False shows the field switched
   *  off with what unlocks it, rather than taking a number nothing will act on. */
  inventoryAllowed?: boolean;
  addons: MenuItem[];
  selectedAddonIds?: string[];
  currency: string;
  submitLabel: string;
  onSubmit: (input: ProductInput, addonIds: string[]) => Promise<void> | void;
  onCancel: () => void;
  onOpenRecipe?: () => void;
}

/** Add/edit form for a product, including which add-on items it offers. */
export default function ProductForm({
  restaurantId,
  initial,
  inventoryAllowed = false,
  addons,
  selectedAddonIds = [],
  currency,
  submitLabel,
  onSubmit,
  onCancel,
  onOpenRecipe,
}: ProductFormProps) {
  const t = useT();
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [price, setPrice] = useState(String(initial?.price ?? ""));
  const [imageUrl, setImageUrl] = useState(initial?.image_url ?? "");
  const [emoji, setEmoji] = useState(initial?.emoji ?? "");
  const [popular, setPopular] = useState(initial?.popular ?? false);
  // Comes off a shelf rather than out of a kitchen.
  const [skipsKitchen, setSkipsKitchen] = useState(initial?.skips_kitchen ?? false);
  const [modifiers, setModifiers] = useState<Modifier[]>(initial?.modifiers ?? []);
  const [dietary, setDietary] = useState<string[]>(initial?.dietary ?? []);
  const [discountPct, setDiscountPct] = useState(String(initial?.discount_pct ?? ""));
  // Empty string and "not counted" are the same thing here, which is why this
  // holds a string rather than a number: 0 means "sold out", not "untracked".
  const [stock, setStock] = useState(
    initial?.stock === null || initial?.stock === undefined ? "" : String(initial.stock),
  );
  // Keep the opening count even if a live menu refresh changes the row.
  const [openedStock] = useState(initial?.stock ?? null);
  const [openedEpoch] = useState(initial?.stock_epoch ?? 0);
  const [picked, setPicked] = useState<string[]>(selectedAddonIds);
  const [saving, setSaving] = useState(false);

  // Nothing to save until something differs from what the form opened with.
  const dirty = useDirty([
    name,
    description,
    price,
    imageUrl,
    emoji,
    popular,
    skipsKitchen,
    modifiers,
    dietary,
    discountPct,
    stock,
    picked,
  ]);

  const close = useDirtyClose(dirty, onCancel, saving);

  // Clamp to the same 0–99 range the DB constraint enforces.
  const pct = Math.min(99, Math.max(0, Number(discountPct) || 0));
  const basePrice = Number(price) || 0;
  const salePrice = Math.round(basePrice * (1 - pct / 100) * 100) / 100;

  function toggleAddon(id: string) {
    setPicked(prev => (prev.includes(id) ? prev.filter(a => a !== id) : [...prev, id]));
  }

  function toggleDietary(key: string) {
    setDietary(prev =>
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key],
    );
  }

  const countedStock = stock.trim() === "" ? null : Number(stock);
  const stockValid = !inventoryAllowed || isProductStock(countedStock);
  const stockInput = !initial
    ? { stock: inventoryAllowed ? countedStock : null }
    : inventoryAllowed && countedStock !== openedStock
      ? { stock: countedStock, expectedStock: openedStock, expectedEpoch: openedEpoch }
      : {};

  const duplicateGroups = duplicateModifierLabels(modifiers);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (duplicateGroups || !stockValid) return;
    setSaving(true);
    try {
      await onSubmit(
        {
          name: name.trim(),
          description: description.trim(),
          price: Number(price) || 0,
          image_url: imageUrl.trim() || null,
          emoji,
          popular,
          skips_kitchen: skipsKitchen,
          modifiers: cleanModifiers(modifiers),
          dietary,
          discount_pct: pct,
          ...stockInput,
        },
        picked,
      );
    } catch {
      // The action already explained the refusal; keep the form open.
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="tt-prodform" onSubmit={handleSubmit}>
      <div className="tt-prodform-row">
        <input
          className="tt-input tt-flex-1"
          placeholder={t("menu.productNamePlaceholder")}
          value={name}
          onChange={e => setName(e.target.value)}
          autoFocus={!initial}
          required
        />
        <input
          className="tt-input tt-menu-number-width"
          type="number"
          step="0.01"
          min="0"
          placeholder={t("menu.pricePlaceholder")}
          value={price}
          onChange={e => setPrice(e.target.value)}
          required
        />
      </div>

      <ProductStockFields
        discountPct={discountPct}
        onDiscountPct={setDiscountPct}
        pct={pct}
        basePrice={basePrice}
        salePrice={salePrice}
        stock={stock}
        onStock={setStock}
        inventoryAllowed={inventoryAllowed}
        currency={currency}
      />

      <textarea
        className="tt-input"
        rows={2}
        placeholder={t("menu.descriptionPlaceholder")}
        value={description}
        onChange={e => setDescription(e.target.value)}
      />

      <DishPhotoField
        restaurantId={restaurantId}
        value={imageUrl || null}
        onChange={url => setImageUrl(url ?? "")}
        emoji={emoji}
        name={name}
      />

      <label className="tt-check">
        <input
          type="checkbox"
          checked={popular}
          onChange={e => setPopular(e.target.checked)}
        />
        {t("menu.markPopular")}
      </label>

      {/* A bottled drink, a packaged snack, a bag of beans: nothing for a cook
          to do. It stays off the kitchen ticket, and a counter sale of nothing
          but these is finished the moment it is charged. Ordering one from a
          table is unchanged — somebody still has to carry it there. */}
      <label className="tt-check">
        <input
          type="checkbox"
          checked={skipsKitchen}
          onChange={e => setSkipsKitchen(e.target.checked)}
        />
        {t("menu.skipsKitchen")}
      </label>
      <p className="tt-muted tt-text-12 tt-product-field-hint-margin">
        {t("menu.skipsKitchenHint")}
      </p>

      <IconPicker value={emoji} onChange={setEmoji} />

      <ModifiersEditor value={modifiers} onChange={setModifiers} />
      {duplicateGroups && <p role="alert">{t("menu.duplicateOptionGroup")}</p>}

      <ProductChips
        dietary={dietary}
        onToggleDietary={toggleDietary}
        addons={addons}
        picked={picked}
        onToggleAddon={toggleAddon}
        currency={currency}
      />

      {onOpenRecipe && (
        <section className="tt-field">
          <h4 className="tt-mod-label">{t("menu.recipe")}</h4>
          <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm"
            disabled={dirty || saving} onClick={onOpenRecipe}>{t("menu.editRecipe")}</button>
          {dirty && <p className="tt-muted tt-costs-hint">{t("menu.saveBeforeRecipe")}</p>}
        </section>
      )}

      <div className="tt-prodform-actions">
        <button
          type="button"
          className="tt-btn tt-btn-ghost tt-btn-sm"
          onClick={close}
        >
          {t("menu.cancel")}
        </button>
        <button
          type="submit"
          className="tt-btn tt-btn-primary tt-btn-sm"
          disabled={!name || !dirty || saving || !stockValid}
        >
          {saving ? t("common.saving") : submitLabel}
        </button>
      </div>
    </form>
  );
}
