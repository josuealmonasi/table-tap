import { saveProduct } from "./product-save";
import type { MenuItem } from "@/lib/types";
import type { EditorContext, ProductInput } from "./types";
import { writeError } from "@/lib/write-result";
import { refreshDinerMenu } from "@/lib/menu-refresh-client";

/** Products: add, copy, edit, delete, reorder within their section. */
export function productActions(ctx: EditorContext) {
  const { supabase, restaurantId, reload } = ctx;
  const { reportError, run, insertReturningId, move } = ctx.w;
  // ── Products ──
  async function addProduct(menuId: string, categoryId: string | null, input: ProductInput, addonIds: string[] = []): Promise<string | undefined> {
    if (!(await ctx.ready())) return undefined;
    try {
      const res = await fetch("/api/products", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ menuId, categoryId, changes: input, addonIds }),
      });
      const data = await res.json();
      if (!res.ok || !data.id) {
        ctx.toast(data.error ?? ctx.t("write.createProduct"), "error");
        return undefined;
      }
      ctx.toast(ctx.t("done.productAdded"));
      await reload();
      return data.id;
    } catch {
      ctx.toast(ctx.t("write.createProduct"), "error");
      return undefined;
    }
  }
  /**
   * Copies a product, its options and its add-on links, into the same section.
   *
   * A menu often carries six versions of one dish — the same burger at three
   * sizes, the same coffee with four milks — and rebuilding the modifier
   * groups by hand each time is the slow part. The copy lands right after the
   * original so it is where the eye already is, and carries "copy" in its name
   * so nobody serves the wrong one while it is being edited.
   */
  async function duplicateProduct(id: string): Promise<string | undefined> {
    if (!(await ctx.ready())) return undefined;
    // What the read just returned, not what was on screen when the button was
    // pressed: a price changed to MX$150 in that read was copied at MX$100,
    // with the old extras (audit L, finding 7).
    const { products, links } = ctx.latest.current;
    const source = products.find(p => p.id === id);
    if (!source) return undefined;

    const taken = new Set(
      products.filter(p => p.menu_id === source.menu_id).map(p => p.name.toLowerCase()),
    );
    let name = `${source.name} copy`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${source.name} copy ${n}`;

    const newId = await insertReturningId(
      "write.createProduct",
      "menu_items",
      {
        restaurant_id: restaurantId,
        menu_id: source.menu_id,
        category_id: source.category_id,
        is_addon: false,
        name,
        description: source.description,
        price: source.price,
        emoji: source.emoji,
        image_url: source.image_url,
        popular: source.popular,
        available: source.available,
        modifiers: source.modifiers,
        dietary: source.dietary,
        discount_pct: source.discount_pct,
        skips_kitchen: source.skips_kitchen,
        // `stock` is deliberately NOT copied: the copy starts untracked. Two
        // dishes each claiming the same twenty portions is twenty portions the
        // kitchen does not have, and a duplicate is a new thing to count.
        // Straight after the original, not at the end of the section.
        sort_order: source.sort_order + 1,
      },
    );
    if (!newId) return undefined;

    // The extras it offers come with it — rebuilding those by hand is the
    // tedious half of copying a dish.
    const addonIds = links[id] ?? [];
    if (addonIds.length > 0) {
      // Said, not swallowed: only announce the copy once its extras land;
      // lost extras would otherwise first be found by a diner.
      const result = await supabase
        .from("item_addons")
        .insert(
          addonIds.map((addon_id, i) => ({ product_id: newId, addon_id, sort_order: i })),
        ).select("product_id, addon_id");
      if (!reportError("write.updateProductExtras", writeError(result, addonIds.length))) {
        await reload();
        return undefined;
      }
      // The copy itself refreshed diners before its extras were linked.
      refreshDinerMenu();
    }

    // Its recipe too, server-side where recipes live: a copy that consumed no
    // ingredients was costed at nothing (D5). A tier without costs has none to copy.
    let recipe: Response | null = null;
    try {
      recipe = await fetch("/api/costs/recipe", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId: newId, lines: [], copyFrom: id }),
      });
    } catch {
      // Offline: the copy stands, and the message below says its recipe did not come.
    }
    if (!recipe || (!recipe.ok && recipe.status !== 403)) {
      await reload();
      ctx.toast(ctx.t("write.copyRecipe"), "error");
      return newId;
    }

    await reload();
    ctx.toast(ctx.t("done.productDuplicated"));
    return newId;
  }

  const updateProduct = (
    id: string,
    input: Partial<ProductInput & { category_id: string | null }>,
    addonIds?: string[],
  ) => saveProduct(ctx, id, input, addonIds);
  const deleteProduct = (id: string) =>
    run(
      "write.deleteProduct",
      supabase.rpc("delete_menu_items_v1", { p_restaurant: restaurantId, p_items: [id] }),
      "done.productDeleted",
    );

  /** Moves a product up/down among its siblings (same menu + same section, including "uncategorized"). */
  async function moveProduct(id: string, direction: "up" | "down"): Promise<void> {
    await move("write.reorderProducts", "menu_items", menu => {
      const product = menu.products.find(p => p.id === id);
      if (!product) return [];
      const sectionIds = new Set(menu.sections.map(s => s.id));
      const inSameGroup = (p: MenuItem) =>
        p.menu_id === product.menu_id &&
        (product.category_id && sectionIds.has(product.category_id)
          ? p.category_id === product.category_id
          : !p.category_id || !sectionIds.has(p.category_id));
      return menu.products.filter(inSameGroup);
    }, id, direction);
  }

  return { addProduct, duplicateProduct, updateProduct, deleteProduct, moveProduct };
}
