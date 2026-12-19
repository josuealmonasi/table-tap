"use client";

import { useEffect, useState } from "react";
import { openMenuRecipe } from "@/lib/costs/menu-recipe-client";
import RecipeDialog from "@/components/dashboard/costs/RecipeDialog.react-component";
import { Modal } from "@/components/ui/Modal.react-component";
import { useT } from "@/lib/i18n/context";

interface MenuRecipeDialogProps {
  productId: string;
  productName: string;
  ask: boolean;
  onClose: () => void;
}

export default function MenuRecipeDialog({ productId, productName, ask, onClose }: MenuRecipeDialogProps) {
  const t = useT();
  const [prompt, setPrompt] = useState(ask);
  const [recipe, setRecipe] = useState<Awaited<ReturnType<typeof openMenuRecipe>>>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (prompt) return;
    let active = true;
    void openMenuRecipe(productId).then(data => {
      if (active) setRecipe(data);
    }, () => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [productId, prompt]);

  if (recipe) return <RecipeDialog {...recipe} onClose={onClose} />;

  const title = prompt ? t("menu.addRecipeNow") : t("costs.recipeTitle", { name: productName });
  return (
    <Modal open onClose={onClose} title={title} maxWidth={460}>
      {prompt ? (
        <div className="tt-prodform-actions">
          <button type="button" className="tt-btn tt-btn-primary" onClick={() => setPrompt(false)}>
            {t("menu.addRecipe")}
          </button>
          <button type="button" className="tt-btn tt-btn-ghost" onClick={onClose}>
            {t("menu.recipeLater")}
          </button>
        </div>
      ) : (
        <>
          {failed || recipe === null
            ? <p role="alert">{t("menu.recipeLoadFailed")}</p>
            : <p role="status">{t("common.loading")}</p>}
          <button type="button" className="tt-btn tt-btn-ghost" onClick={onClose}>{t("common.cancel")}</button>
        </>
      )}
    </Modal>
  );
}
