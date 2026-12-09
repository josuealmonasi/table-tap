"use client";

import { useState } from "react";
import { formatMoney } from "@/lib/format";
import type { MenuItem, Modifier, OrderLineItem } from "@/lib/types";
import { dietaryTags, tagLabel } from "@/lib/dietary";
import { useDietaryTags } from "@/components/DietaryTagsContext";
import { itemSalePrice, MAX_LINE_QTY } from "@/lib/pricing";
import { missingRequired } from "@/lib/modifiers";
import { quoteItemLine } from "@/lib/item-quote";
import NoteField from "./NoteField";
import type { CartPromo } from "@/lib/pricing";
import { useT, useLocale } from "@/lib/i18n/context";
import ModifierGroup from "./ModifierGroup";
import { BackIcon } from "@/components/ui/icons";
import DishImage from "./DishImage";

/** Item customisation screen: modifiers, extras, special requests, qty → add to cart. */
export default function ItemDetailScreen({
  item,
  extras,
  currency,
  onBack,
  onAdd,
  initialLine,
  unavailableMessage,
  promos = [],
  cartLines = [],
}: {
  item: MenuItem;
  extras: MenuItem[];
  currency: string;
  onBack: () => void;
  onAdd: (line: OrderLineItem) => void;
  /** Editing an existing cart line: prefills choices and relabels the button. */
  initialLine?: OrderLineItem;
  /** Keep the draft visible when this item can no longer be added. */
  unavailableMessage?: string;
  /** The quantity deals on sale, priced exactly as the cart prices them. */
  promos?: CartPromo[];
  /** Every other line in the cart — when editing, without the line edited. */
  cartLines?: OrderLineItem[];
}) {
  const t = useT();
  const { locale: lang } = useLocale();
  const allTags = useDietaryTags();
  const [mods, setMods] = useState<Record<string, string | string[]>>(
    initialLine?.mods ?? {},
  );
  const [extraIds, setExtraIds] = useState<string[]>(
    initialLine?.extras?.map(e => e.id) ?? [],
  );
  const [qty, setQty] = useState(initialLine?.qty ?? 1);
  const [notes, setNotes] = useState(initialLine?.notes ?? "");
  // Only after a blocked attempt — flagging groups red on open would tell a
  // customer they'd done something wrong before they'd done anything.
  const [showMissing, setShowMissing] = useState(false);

  // Same rule the checkout route re-runs server-side against DB modifiers.
  const missing = missingRequired(item.modifiers, mods);

  function toggleMod(label: string, option: string, type: Modifier["type"]) {
    setMods(prev => {
      if (type === "single") return { ...prev, [label]: option };
      const cur = (prev[label] as string[]) ?? [];
      return {
        ...prev,
        [label]: cur.includes(option) ? cur.filter(o => o !== option) : [...cur, option],
      };
    });
  }

  function toggleExtra(id: string) {
    setExtraIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  }

  const chosenExtras = extras.filter(e => extraIds.includes(e.id));
  // Extras are never discounted, so only the base price gets the % off.
  const onSale = (item.discount_pct ?? 0) > 0;
  const salePrice = itemSalePrice(item.price, item.discount_pct);

  // A dish covered by a 2x1 used to look exactly like any other on this
  // screen — the offer only surfaced once it had already applied in the cart,
  // which is too late to influence the decision it exists to influence.
  // The line as it would be added: the price below is the cart priced with
  // and without it, by the same priceCart the cart and checkout run. A quantity
  // deal applies across every line of this product, so what the diner already
  // has in the cart decides what this one costs.
  const line: OrderLineItem = {
    itemId: item.id,
    name: item.name,
    emoji: item.emoji,
    // The full price plus the discount travels with the line; checkout
    // re-reads both from the DB, so this is a snapshot, never the authority.
    price: item.price,
    discountPct: item.discount_pct ?? 0,
    qty,
    mods,
    extras: chosenExtras.map(e => ({
      id: e.id,
      name: e.name,
      emoji: e.emoji,
      price: e.price,
    })),
    notes: notes || undefined,
  };
  const deal = quoteItemLine(cartLines, line, promos);
  // What the same items would cost without the deal, so the saving is visible
  // before committing rather than only once it lands in the cart.
  const { total: lineTotal, full: fullPrice, step, promoName } = deal;

  function handleAdd() {
    if (unavailableMessage) return;
    if (missing.length > 0) {
      setShowMissing(true);
      return;
    }
    onAdd(line);
  }

  return (
    <div className="tt-root tt-dish-detail">
      <div className="tt-dish-detail-scroll">
        <div className="tt-item-hero">
          <DishImage url={item.image_url} emoji={item.emoji} name={item.name} variant="hero" />
          <button className="tt-back" onClick={onBack} aria-label={t("common.back")}>
            <BackIcon size={18} weight="bold" />
          </button>
        </div>
        <div style={{ padding: "var(--tt-space-5)" }}>
          <div className="tt-detail-head">
            <h2 className="tt-serif" style={{ margin: 0, fontSize: 24 }}>
              {item.name}
            </h2>
            <span className="tt-price-lg">
              {onSale && <s className="tt-was">{formatMoney(item.price, currency)}</s>}
              {formatMoney(onSale ? salePrice : item.price, currency)}
            </span>
          </div>
          <p className="tt-muted" style={{ lineHeight: 1.6 }}>
            {item.description}
          </p>

          {promoName && (
            <div className="tt-promo-callout">
              <span className="tt-deal">{promoName}</span>
              {deal.applied && <span>{t("promos.applied")}</span>}
              {step && (
                <span>
                  {t("promos.oneMore", {
                    qty: step.addQty,
                    amount: formatMoney(step.save, currency),
                  })}
                </span>
              )}
            </div>
          )}

          {dietaryTags(item.dietary, allTags).length > 0 && (
            <div className="tt-diet-row" style={{ marginBottom: "var(--tt-space-4)" }}>
              {dietaryTags(item.dietary, allTags).map(tag => (
                <span
                  key={tag.key}
                  className="tt-diet-badge"
                  title={tagLabel(tag, t, lang)}
                >
                  {tag.emoji} {tagLabel(tag, t, lang)}
                </span>
              ))}
            </div>
          )}

          {item.modifiers.map(mod => (
            <ModifierGroup
              key={mod.label}
              modifier={mod}
              value={mods[mod.label]}
              missing={showMissing && missing.includes(mod.label)}
              onToggle={option => toggleMod(mod.label, option, mod.type)}
            />
          ))}

          {extras.length > 0 && (
            <div className="tt-dish-extras" style={{ marginBottom: "var(--tt-space-5)" }}>
              <div className="tt-mod-label">
                {t("item.addExtras")} <span className="tt-muted">{t("item.optional")}</span>
              </div>
              <div className="tt-chips">
                {extras.map(extra => {
                  const on = extraIds.includes(extra.id);
                  return (
                    <button
                      key={extra.id}
                      className={`tt-chip ${on ? "tt-chip-on" : ""}`}
                      onClick={() => toggleExtra(extra.id)}
                    >
                      {extra.emoji ? `${extra.emoji} ` : ""}
                      {extra.name}
                      {extra.price > 0 ? ` +${formatMoney(extra.price, currency)}` : ""}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ marginBottom: "var(--tt-space-5)" }}>
            <NoteField
              label={t("item.specialRequests")}
              placeholder={t("item.requestsPlaceholder")}
              value={notes}
              onChange={setNotes}
            />
          </div>
        </div>
      </div>

      {/* Pinned below the scroll area. A dish with a dozen extras
          and nine dietary tags pushes this well past the fold, and an
          "Add to cart" you have to go looking for is the one control on the
          screen that must never need finding. */}
      {unavailableMessage && <p className="tt-req-note" role="status">{unavailableMessage}</p>}
      {!unavailableMessage && missing.length > 0 && (
        <p className="tt-req-note" role="status">
          {t("item.chooseFirst", { groups: missing.join(", ") })}
        </p>
      )}
      <div className="tt-detail-actions">
        <div className="tt-stepper">
          <button onClick={() => setQty(q => Math.max(1, q - 1))}>−</button>
          <span>{qty}</span>
          <button
            disabled={qty >= MAX_LINE_QTY}
            onClick={() => setQty(q => Math.min(MAX_LINE_QTY, q + 1))}
          >
            +
          </button>
        </div>
        <button
          className="tt-btn tt-btn-primary"
          style={{ flex: 1 }}
          disabled={Boolean(unavailableMessage) || missing.length > 0}
          onClick={handleAdd}
        >
          <span>{t(initialLine ? "item.updateItem" : "item.addToCart")}</span>
          <span className="tt-btn-price">
            {lineTotal < fullPrice && (
              <s className="tt-was">{formatMoney(fullPrice, currency)}</s>
            )}
            {formatMoney(lineTotal, currency)}
          </span>
        </button>
      </div>
    </div>
  );
}
