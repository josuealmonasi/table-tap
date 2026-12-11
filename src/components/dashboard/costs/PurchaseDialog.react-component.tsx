"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import PendingAttempt from "@/components/ui/PendingAttempt.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useToast } from "@/components/ui/Toast.react-component";
import { useT } from "@/lib/i18n/context";
import { formatMoney } from "@/lib/format";
import { amount, change } from "@/lib/costs/display";
import { decimal, MAX_PURCHASE_PACKS, packLabel, purchaseTotal } from "@/lib/costs/input";
import type { StockIngredient } from "@/lib/costs/stock-server";
import { useCostsSend } from "@/hooks/useCostsSend";

interface PurchaseDialogProps {
  open: boolean;
  storageKey?: string;
  ingredients: StockIngredient[];
  currency: string;
  onClose: () => void;
}

/**
 * A delivery: what came in, how many packs, what was paid. The price per
 * pack it works out to is shown against what the ingredient cost before —
 * this is where a supplier's rise is first noticed, and saving it makes it
 * the ingredient's price.
 */
export default function PurchaseDialog({ open, onClose, storageKey, ...rest }: PurchaseDialogProps) {
  const t = useT();
  const send = useCostsSend(true, storageKey);
  const [reviewedIngredients, setReviewedIngredients] = useState(rest.ingredients);
  if (!send.pending() && reviewedIngredients !== rest.ingredients) setReviewedIngredients(rest.ingredients);
  return (
    <Modal open={open} onClose={onClose} maxWidth={460} title={t("costs.purchaseTitle")}>
      {open && <PurchaseForm send={send} onClose={onClose} {...rest} ingredients={send.pending() ? reviewedIngredients : rest.ingredients} />}
    </Modal>
  );
}

function PurchaseForm({ ingredients, currency, onClose, send }: Omit<PurchaseDialogProps, "open" | "storageKey"> & { send: ReturnType<typeof useCostsSend> }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const frozen = send.frozen<{ ingredientId: string; packs: string; total: string; packSize?: number }>();
  const pending = send.pending();
  const [ingredientId, setIngredientId] = useState(frozen?.ingredientId ?? "");
  const [packs, setPacks] = useState(frozen?.packs ?? "");
  const [total, setTotal] = useState(frozen?.total ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ingredient = ingredients.find(i => i.id === (frozen?.ingredientId ?? ingredientId)) ?? null;
  const n = decimal(frozen?.packs ?? packs, MAX_PURCHASE_PACKS, 3);
  const paid = purchaseTotal(frozen?.total ?? total);
  const each = n && typeof paid === "number" ? paid / n : null;
  const pack = ingredient ? packLabel(frozen?.packSize ?? ingredient.pack_size, ingredient.unit) : null;
  const packText = pack ? ` (${amount(pack.size)} ${t(`costs.unitShort.${pack.unit}`)})` : "";
  const totalError = typeof paid === "string" && total.trim() !== "" ? paid : null;
  const canSave = !busy && (pending || (Boolean(ingredientId && packs) && typeof paid === "number"));

  async function save(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError(null);
    // The pack size shown rides with the delivery; the server refuses if it changed (D2).
    const failed = await send("/api/costs/purchases", "POST", { ingredientId, packs, total, packSize: ingredient ? Number(ingredient.pack_size) : null });
    setBusy(false);
    if (failed) return setError(failed);
    toast(t("costs.purchaseSaved"));
    onClose();
    router.refresh();
  }

  return (
    <form className="tt-prodform" onSubmit={e => void save(e)}>
      {send.unconfirmed() && <PendingAttempt message={t("pending.purchase")} busy={busy} onDiscard={send.discard} />}
      {frozen ? (
        <dl className="tt-field">
          <dt className="tt-mod-label">{t("costs.purchaseIngredient")}</dt>
          <dd>{ingredient?.name ?? frozen.ingredientId}</dd>
          <dt className="tt-mod-label">{t("costs.purchasePacks")}{packText}</dt>
          <dd>{frozen.packs}</dd>
          <dt className="tt-mod-label">{t("costs.purchaseTotal")}</dt>
          <dd>{frozen.total}</dd>
        </dl>
      ) : (
        <>
          <label className="tt-field">
            <span className="tt-mod-label">{t("costs.purchaseIngredient")}</span>
            <select disabled={busy} className="tt-input" value={ingredientId} onChange={e => setIngredientId(e.target.value)} required>
              <option value="">{t("waste.choose")}</option>
              {ingredients.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
          </label>
          <label className="tt-field">
            <span className="tt-mod-label">
              {t("costs.purchasePacks")}
              {packText && <span className="tt-muted">{packText}</span>}
            </span>
            <input disabled={busy} className="tt-input" inputMode="decimal" value={packs} onChange={e => setPacks(e.target.value)} required />
          </label>
          <label className="tt-field">
            <span className="tt-mod-label">{t("costs.purchaseTotal")}</span>
            <input disabled={busy} className="tt-input" inputMode="decimal" value={total} onChange={e => setTotal(e.target.value)}
              aria-invalid={Boolean(totalError)} aria-describedby="purchase-total-hint" required />
            <span id="purchase-total-hint" className={totalError ? "tt-field-error" : "tt-muted tt-costs-hint"}>
              {t(totalError ?? "costs.purchasePositiveTotal")}
            </span>
          </label>
        </>
      )}
      {ingredient && each !== null && (
        <p className="tt-muted tt-costs-hint" role="status">
          {t("costs.purchasePreview", { price: formatMoney(each, currency), change: change(ingredient.pack_price, each) || "=" })}
        </p>
      )}
      {error && <p className="tt-field-error" role="alert">{error}</p>}
      <div className="tt-prodform-actions">
        <button type="submit" className="tt-btn tt-btn-primary" formNoValidate={pending} disabled={!canSave}>
          {busy ? t("common.saving") : pending ? t("pending.sendAgain") : t("costs.purchaseRecord")}
        </button>
        <button type="button" className="tt-btn tt-btn-ghost" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    </form>
  );
}
