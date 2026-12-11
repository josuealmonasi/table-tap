"use client";

import { useMemo, useState } from "react";
import { useT } from "@/lib/i18n/context";
import { useToast } from "@/components/ui/Toast.react-component";
import { useConfirm } from "@/components/ui/ConfirmDialog.react-component";
import { usePromotions, type PromotionInput } from "@/hooks/usePromotions";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";
import type { PromotionWithItems } from "@/lib/promotions";
import ComboForm from "./ComboForm.react-component";
import QuantityForm from "./QuantityForm.react-component";
import PromotionRow from "./PromotionRow.react-component";
import CouponsPanel from "./CouponsPanel.react-component";
import PlanLock from "@/components/dashboard/plan/PlanLock.react-component";
import { ListSkeleton } from "@/components/ui/Skeleton.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useRowMemory } from "@/hooks/useRowMemory";
import { AddIcon } from "@/components/ui/icons.react-component";

/** Combo bundles and quantity deals for one restaurant. */
export default function PromotionsPanel({
  restaurantId,
  currency,
  timeZone = "America/Mexico_City",
  couponsAllowed,
  couponsUnlockWith,
  promosAllowed = true,
  promosUnlockWith = "servicio",
  isOwner,
}: {
  restaurantId: string;
  currency: string;
  timeZone?: string;
  /** This tier includes coupon codes. Decided on the server. */
  couponsAllowed: boolean;
  /** The cheapest tier that does, named by the lock. */
  couponsUnlockWith: string;
  /** Whether this tier includes promotions at all. */
  promosAllowed?: boolean;
  /** The cheapest tier that includes them. */
  promosUnlockWith?: string;
  /** Whether the viewer can change the plan a lock names. */
  isOwner: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<PromotionWithItems | null>(null);
  const [creating, setCreating] = useState<"combo" | "deal" | null>(null);

  /** One dialog serves both jobs, so create and edit can't drift apart. */
  function closeForm() {
    setEditing(null);
    setCreating(null);
  }
  const {
    promotions,
    products,
    categories,
    activeMenuIds,
    loading,
    loadFailed,
    reload,
    create,
    update,
    setActive,
    remove,
  } = usePromotions(restaurantId);
  const rows = useRowMemory("promotions", 3, loading ? undefined : promotions.length);
  const itemsById = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const categoriesById = useMemo(
    () => new Map(categories.map(c => [c.id, c])),
    [categories],
  );

  const editingCombo = editing?.kind === "combo" ? editing : null;
  const editingDeal = editing && editing.kind !== "combo" ? editing : null;

  const [saving, setSaving] = useState(false);

  /** One path for both, so an edit can't drift from a create. */
  async function save(input: PromotionInput) {
    setSaving(true);
    const err = editing ? await update(editing.id, input) : await create(input);
    setSaving(false);
    if (!err) closeForm();
    toast(
      err ?? (editing ? t("promos.updated") : t("promos.created")),
      err ? "error" : "info",
    );
    return !err;
  }

  // Confirm the pause too: without it the only feedback was the label
  // flipping, which is easy to miss.
  async function toggle(p: PromotionWithItems): Promise<void> {
    const next = !p.active;
    const err = await setActive(p.id, next);
    toast(
      err ?? t(next ? "promos.resumed_ok" : "promos.paused_ok"),
      err ? "error" : "info",
    );
  }

  async function del(p: PromotionWithItems) {
    const ok = await confirm({
      title: t("promos.deleteConfirm", { name: p.name }),
      message: t("promos.deleteMsg"),
      danger: true,
    });
    if (!ok) return;
    const err = await remove(p.id);
    toast(err ?? t("promos.deleted"), err ? "error" : "info");
  }

  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb
            trail={[
              { labelKey: "nav.dashboard", href: "/dashboard" },
              { labelKey: "nav.promos" },
            ]}
          />
        </header>

        <div className="tt-cols">
          <div className="tt-section">
            <div className="tt-section-head">
              <h3 className="tt-serif tt-m-0">
                {t("promos.title")}
              </h3>
            </div>
            <p className="tt-muted tt-text-13 tt-mt-0">
              {t("promos.hint")}
            </p>

            {/* The create forms live behind these, in the same dialog editing
                uses, so the section leads with the deals that already exist.

                On a tier without promotions the lock stands where the buttons
                would be. Before this the buttons were offered and the dialog
                opened, and only on save did /api/promotions answer 403 — after
                the owner had picked the dishes and set a price. */}
            {promosAllowed ? (
              <div className="tt-promo-add tt-mb-4">
                <button
                  className="tt-btn tt-btn-primary tt-btn-sm"
                  onClick={() => setCreating("combo")}
                >
                  <AddIcon size={16} aria-hidden="true" />{t("promos.newCombo")}
                </button>
                <button
                  className="tt-btn tt-btn-primary tt-btn-sm"
                  onClick={() => setCreating("deal")}
                >
                  <AddIcon size={16} aria-hidden="true" />{t("promos.newDeal")}
                </button>
              </div>
            ) : (
              <div className="tt-mb-4">
                <PlanLock
                  feature="promotions"
                  unlocksWith={promosUnlockWith}
                  isOwner={isOwner}
                />
                {/* The saved ones are still listed, with their switches, so
                    say plainly that none of them reaches a diner right now. */}
                {!loading && promotions.length > 0 && (
                  <p className="tt-muted tt-text-13 tt-mb-0">
                    {t("promos.lockedSaved")}
                  </p>
                )}
              </div>
            )}

            {loading ? (
              <ListSkeleton rows={rows} />
            ) : loadFailed ? (
              <p className="tt-muted">
                {t("promos.loadFailed")}{" "}
                <button
                  type="button"
                  className="tt-btn tt-btn-ghost tt-btn-sm"
                  onClick={reload}
                >
                  {t("fallback.retry")}
                </button>
              </p>
            ) : promotions.length === 0 ? (
              <p className="tt-muted">{t("promos.empty")}</p>
            ) : (
              <div className="tt-coupon-list">
                {promotions.map(p => (
                  <PromotionRow
                    key={p.id}
                    promotion={p}
                    products={products}
                    itemsById={itemsById}
                    categoriesById={categoriesById}
                    activeMenuIds={activeMenuIds}
                    currency={currency}
                    onEdit={setEditing}
                    onToggle={p2 => void toggle(p2)}
                    onDelete={p2 => void del(p2)}
                  />
                ))}
              </div>
            )}
          </div>
          {/* Coupons are the third kind of discount, so they belong beside the
              other two rather than buried in Settings. On a tier without them
              the lock stands in the same column, so the page keeps its shape. */}
          {couponsAllowed ? (
            <CouponsPanel restaurantId={restaurantId} currency={currency} timeZone={timeZone} />
          ) : (
            <PlanLock
              feature="coupons"
              unlocksWith={couponsUnlockWith}
              isOwner={isOwner}
            />
          )}
        </div>
      </div>

      {/* Editing happens in a dialog, the same as products, sections and
          add-ons. Filling the create form further down the page meant the
          click appeared to do nothing until you scrolled, and the form's
          heading was the only clue you were no longer creating. */}
      <Modal
        open={!!editing || !!creating}
        onClose={closeForm}
        maxWidth={720}
        title={
          editing
            ? t("common.editingNamed", { name: editing.name })
            : creating === "combo"
              ? t("promos.newCombo")
              : creating === "deal"
                ? t("promos.newDeal")
                : ""
        }
      >
        {(editingCombo || creating === "combo") && (
          <ComboForm
            key={editingCombo?.id ?? "new-combo"}
            products={products}
            categories={categories}
            currency={currency}
            saving={saving}
            initial={editingCombo ?? undefined}
            onCancel={closeForm}
            onSubmit={input => save(input)}
          />
        )}
        {(editingDeal || creating === "deal") && (
          <QuantityForm
            key={editingDeal?.id ?? "new-deal"}
            products={products}
            categories={categories}
            currency={currency}
            saving={saving}
            initial={editingDeal ?? undefined}
            onCancel={closeForm}
            onSubmit={input => save(input)}
          />
        )}
      </Modal>
    </div>
  );
}
