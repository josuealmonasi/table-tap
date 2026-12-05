"use client";

import { dateLocale, formatMoney } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n/context";
import { isProductStock, MAX_PRODUCT_STOCK } from "@/lib/product-stock";

interface ProductStockFieldsProps {
  discountPct: string;
  onDiscountPct: (value: string) => void;
  /** The clamped percentage, and the prices it produces. */
  pct: number;
  basePrice: number;
  salePrice: number;
  stock: string;
  onStock: (value: string) => void;
  /** Whether the plan includes counting stock. */
  inventoryAllowed: boolean;
  currency: string;
}

/** What the dish costs a diner after its discount, and how many are left. */
export default function ProductStockFields(p: ProductStockFieldsProps) {
  const t = useT();
  const { locale } = useLocale();
  const invalidStock = p.inventoryAllowed && p.stock !== "" && !isProductStock(Number(p.stock));
  return (
    <>
      <div className="tt-prodform-row">
        <input
          className="tt-input"
          style={{ width: 110 }}
          type="number"
          step="1"
          min="0"
          max="99"
          placeholder={t("menu.discountPlaceholder")}
          value={p.discountPct}
          onChange={e => p.onDiscountPct(e.target.value)}
        />
        <span className="tt-muted" style={{ fontSize: 13 }}>
          {p.pct > 0 ? (
            <>
              <s>{formatMoney(p.basePrice, p.currency)}</s>{" "}
              <strong className="tt-accent">
                {formatMoney(p.salePrice, p.currency)}
              </strong>{" "}
              {t("menu.discountShownToCustomers")}
            </>
          ) : (
            t("menu.discountHint")
          )}
        </span>
      </div>

      <div className="tt-prodform-row">
        {p.inventoryAllowed && <input
          className="tt-input"
          style={{ width: 110 }}
          type="number"
          step="1"
          min="0"
          max={MAX_PRODUCT_STOCK}
          inputMode="numeric"
          aria-label={t("menu.stock")}
          aria-invalid={invalidStock || undefined}
          placeholder={t("menu.stockPlaceholder")}
          value={p.stock}
          onChange={e => p.onStock(e.target.value)}
        />}
        <span className="tt-muted" style={{ fontSize: 13 }}>
          {p.inventoryAllowed ? t("menu.stockHint") : t("menu.stockLocked")}
        </span>
      </div>
      {invalidStock && (
        <p className="tt-field-error" role="alert">
          {t("menu.stockRange", { max: MAX_PRODUCT_STOCK.toLocaleString(dateLocale(locale)) })}
        </p>
      )}
    </>
  );
}
