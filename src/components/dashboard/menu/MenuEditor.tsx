"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Restaurant } from "@/lib/types";
import type { StoredIconGroup } from "@/lib/icon-groups";
import type { StoredDietaryTag } from "@/lib/dietary";
import { useMenuEditor } from "@/hooks/useMenuEditor";
import { useBulkSelect } from "@/hooks/useBulkSelect";
import { useT } from "@/lib/i18n/context";
import BulkBar from "./BulkBar";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { menuSlug } from "@/lib/slug";
import AddonsPanel from "./AddonsPanel";
import IconGroupsPanel from "./IconGroupsPanel";
import { IconGroupsProvider } from "./IconGroupsContext";
import DietaryPanel from "./DietaryPanel";
import { DietaryTagsProvider } from "@/components/DietaryTagsContext";
import AddSectionForm from "./AddSectionForm";
import SectionEditor from "./SectionEditor";
import ImportMenuDialog from "./ImportMenuDialog";
import EditorHeader from "./EditorHeader";
import { OrdersIcon } from "@/components/ui/icons";
import { ModalRecoveryContext } from "@/components/ui/ModalRecovery";
import MenuReloadNotice from "./MenuReloadNotice";
import MenuRecipeDialog from "./MenuRecipeDialog.react-component";

interface MenuEditorProps {
  restaurant: Restaurant;
  menuId: string;
  menuName: string;
  /** The restaurant's own icon-picker groups, from the server. */
  iconGroups?: StoredIconGroup[];
  /** The restaurant's dietary / allergen tags, from the server. */
  dietaryTags?: StoredDietaryTag[];
  /** Whether the plan includes counting stock. */
  inventoryAllowed?: boolean;
  costsAllowed?: boolean;
}

/**
 * Editor for a single menu: its sections, products and extras. Reached from the
 * dashboard at /dashboard/{menu-name}. Everything here belongs to this menu only.
 */
export default function MenuEditor({
  restaurant,
  menuId,
  menuName,
  iconGroups = [],
  dietaryTags = [],
  inventoryAllowed = false,
  costsAllowed = false,
}: MenuEditorProps) {
  const t = useT();
  const editor = useMenuEditor(restaurant.id);
  const currency = restaurant.currency;
  const router = useRouter();
  const [search, setSearch] = useState("");
  // The import dialog: shut, open on a file, or open on the café template.
  const [importing, setImporting] = useState<"file" | "template" | null>(null);
  const [recipe, setRecipe] = useState<{ id: string; name: string; ask: boolean } | null>(null);
  const openRecipe = costsAllowed ? (id: string, name: string) => setRecipe({ id, name, ask: false }) : undefined;
  const bulk = useBulkSelect();

  // If this menu was deleted from another tab, bounce back to the dashboard
  // instead of showing a dead editor.
  useEffect(() => {
    if (!editor.loading && !editor.loadFailed && !editor.menus.some(m => m.id === menuId)) {
      router.replace("/dashboard");
    }
  }, [editor.loading, editor.loadFailed, editor.menus, menuId, router]);

  const currentMenu = editor.menus.find(m => m.id === menuId);
  const liveName = currentMenu?.name ?? menuName;

  const nameTaken = (name: string, exceptId?: string) =>
    editor.menus.some(m => m.id !== exceptId && menuSlug(m.name) === menuSlug(name));

  // Scope everything to this menu.
  const menuSections = editor.sections.filter(s => s.menu_id === menuId);
  const menuProducts = editor.products.filter(p => p.menu_id === menuId);
  const menuAddons = editor.addons.filter(a => a.menu_id === menuId);

  // Client-side search: filters what's SHOWN (products per section + extras);
  // the full addon list still backs the attach-extras forms.
  const q = search.trim().toLowerCase();
  const matches = (name: string, description?: string | null) =>
    !q || name.toLowerCase().includes(q) || (description ?? "").toLowerCase().includes(q);
  const shownProducts = menuProducts.filter(p => matches(p.name, p.description));

  const sectionIds = new Set(menuSections.map(s => s.id));
  const uncategorized = shownProducts.filter(
    p => !p.category_id || !sectionIds.has(p.category_id),
  );
  // While searching, sections with no hits disappear instead of sitting empty.
  const shownSections = q
    ? menuSections.filter(s => shownProducts.some(p => p.category_id === s.id))
    : menuSections;
  const nothingMatches =
    q && shownProducts.length === 0 && !menuAddons.some(a => matches(a.name));

  const menuEmpty = menuSections.length === 0 && menuProducts.length === 0;
  const addSection = (name: string) => editor.addSection(menuId, name);
  const recoveryNotice = editor.loadFailed ? <MenuReloadNotice reload={editor.reload} /> : null;

  return (
    <DietaryTagsProvider tags={dietaryTags}>
      <IconGroupsProvider groups={iconGroups}>
        <div className="tt-dash">
          <div className="container">
            {recoveryNotice}
            <ModalRecoveryContext.Provider value={{ blocked: editor.loadFailed, notice: recoveryNotice }}>
            <fieldset disabled={editor.loadFailed} style={{ border: 0, padding: 0, marginInline: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--tt-space-4)" }}>
            {costsAllowed && recipe && (
              <MenuRecipeDialog key={recipe.id} productId={recipe.id} productName={recipe.name}
                ask={recipe.ask} onClose={() => setRecipe(null)} />
            )}
            <ImportMenuDialog
              open={importing !== null}
              withTemplate={importing === "template"}
              currency={currency}
              existingNames={menuProducts.map(p => p.name)}
              onClose={() => setImporting(null)}
              onImport={rows => editor.importRows(menuId, rows)}
            />
            <EditorHeader
              menus={editor.menus}
              menuId={menuId}
              menuName={liveName}
              onRenameMenu={editor.renameMenu}
              nameTaken={nameTaken}
              showTools={!editor.loading && !menuEmpty}
              search={search}
              onSearch={setSearch}
              selecting={bulk.selecting}
              onToggleSelecting={() =>
                bulk.selecting ? bulk.exit() : bulk.setSelecting(true)
              }
            />

            {editor.loading ? (
              <div className="tt-menu-grid">
                <SectionSkeleton rows={1} />
                <SectionSkeleton rows={3} />
                <SectionSkeleton rows={2} />
              </div>
            ) : !editor.hasLoaded ? null : menuEmpty ? (
              // A fresh menu: invite the first section instead of showing the bare form.
              <div className="tt-section">
                <div className="tt-empty">
                  <OrdersIcon size={40} className="tt-empty-icon" />
                  <strong>{t("menu.addFirstSection")}</strong>
                  <p
                    className="tt-muted"
                    style={{ fontSize: 13, margin: "var(--tt-space-1) 0 var(--tt-space-4)", maxWidth: 360 }}
                  >
                    {t("menu.addFirstSectionHint", { name: liveName })}
                  </p>
                  <AddSectionForm onAdd={addSection} autoFocus />
                  {/* Or the whole menu at once: a café switching over brings
                      the spreadsheet it already keeps, or starts from ours. */}
                  <div className="tt-import-links" style={{ marginTop: "var(--tt-space-3)", justifyContent: "center" }}>
                    <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={() => setImporting("file")}>
                      {t("menuImport.open")}
                    </button>
                    <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={() => setImporting("template")}>
                      {t("menuImport.template")}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="tt-menu-layout">
                <div className="tt-menu-grid">
                  {/* Step 1 — sections within this menu. */}
                  <div className="tt-section">
                    <div className="tt-section-head">
                      <h3 className="tt-serif" style={{ margin: 0 }}>
                        {t("menu.sections")}
                      </h3>
                      <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm" onClick={() => setImporting("file")}>
                        {t("menuImport.open")}
                      </button>
                    </div>
                    <p className="tt-muted" style={{ fontSize: 13, marginTop: 0 }}>
                      {t("menu.sectionsHint")}
                    </p>
                    <AddSectionForm onAdd={addSection} />
                  </div>

                  {nothingMatches && (
                    <div className="tt-section">
                      <p className="tt-muted" style={{ fontSize: 13, margin: 0 }}>
                        {t("menu.nothingMatches", { q: search.trim() })}
                      </p>
                    </div>
                  )}

                  {/* Step 2 — products within each section. Reorder arrows pause
                while a search filters the view (indices wouldn't be real). */}
                  {shownSections.map((section, i) => (
                    <SectionEditor
                      inventoryAllowed={inventoryAllowed}
                      onOpenRecipe={openRecipe}
                      restaurantId={restaurant.id}
                      key={section.id}
                      section={section}
                      products={shownProducts.filter(p => p.category_id === section.id)}
                      addons={menuAddons}
                      links={editor.links}
                      currency={currency}
                      onRename={editor.renameSection}
                      onSetStation={editor.setSectionStation}
                      onDelete={editor.deleteSection}
                      onAddProduct={addProductWithAddons}
                      onUpdateProduct={updateProductWithAddons}
                      onDeleteProduct={editor.deleteProduct}
                      onDuplicateProduct={editor.duplicateProduct}
                      onToggleAvailable={editor.setAvailability}
                      categories={menuSections}
                      onMoveProduct={(productId, categoryId) =>
                        editor.updateProduct(productId, { category_id: categoryId })
                      }
                      onCreateCategory={addSection}
                      onReorderProduct={editor.moveProduct}
                      canMoveSectionUp={!q && i > 0}
                      canMoveSectionDown={!q && i < menuSections.length - 1}
                      onMoveSection={editor.moveSection}
                      selectedIds={bulk.selecting ? bulk.selected : undefined}
                      onToggleSelect={bulk.selecting ? bulk.toggle : undefined}
                    />
                  ))}

                  {uncategorized.length > 0 && (
                    <SectionEditor
                      restaurantId={restaurant.id}
                      section={null}
                      onOpenRecipe={openRecipe}
                      products={uncategorized}
                      addons={menuAddons}
                      links={editor.links}
                      currency={currency}
                      onRename={async () => false}
                      onDelete={async () => false}
                      onAddProduct={addProductWithAddons}
                      onUpdateProduct={updateProductWithAddons}
                      onDeleteProduct={editor.deleteProduct}
                      onDuplicateProduct={editor.duplicateProduct}
                      onToggleAvailable={editor.setAvailability}
                      categories={menuSections}
                      onMoveProduct={(productId, categoryId) =>
                        editor.updateProduct(productId, { category_id: categoryId })
                      }
                      onCreateCategory={addSection}
                      onReorderProduct={editor.moveProduct}
                      selectedIds={bulk.selecting ? bulk.selected : undefined}
                      onToggleSelect={bulk.selecting ? bulk.toggle : undefined}
                    />
                  )}
                </div>

                {/* Step 3 — optional add-ons, attached to products in this menu.
                Sits beside the sections on desktop, below them on mobile. */}
                <aside className="tt-menu-side">
                  <div className="tt-section-head" style={{ marginTop: "var(--tt-space-2)" }}>
                    <h3 className="tt-serif" style={{ margin: 0 }}>
                      {t("menu.extras")}{" "}
                      <span
                        className="tt-muted"
                        style={{ fontWeight: 400, fontSize: 14 }}
                      >
                        {t("menu.extrasOptional")}
                      </span>
                    </h3>
                  </div>
                  <AddonsPanel
                    addons={menuAddons}
                    searchQuery={q}
                    selectedIds={bulk.selecting ? bulk.selected : undefined}
                    onToggleSelect={bulk.selecting ? bulk.toggle : undefined}
                    currency={currency}
                    onAdd={input => editor.addAddon(menuId, input)}
                    onUpdate={editor.updateAddon}
                    onDelete={editor.deleteAddon}
                    onToggleAvailable={editor.setAvailability}
                    onMove={editor.moveAddon}
                  />
                  <IconGroupsPanel groups={iconGroups} />
                  <DietaryPanel tags={dietaryTags} />
                </aside>
              </div>
            )}

            {bulk.selecting && (
              <BulkBar
                count={bulk.selected.size}
                onCancel={bulk.exit}
                onDelete={async () => {
                  if (await editor.deleteItems([...bulk.selected])) bulk.exit();
                }}
              />
            )}
            </fieldset>
            </ModalRecoveryContext.Provider>
          </div>
        </div>
      </IconGroupsProvider>
    </DietaryTagsProvider>
  );

  // Create the dish and its chosen extras together, or keep the draft open.
  async function addProductWithAddons(
    categoryId: string | null,
    input: Parameters<typeof editor.addProduct>[2],
    addonIds: string[],
  ) {
    const id = await editor.addProduct(menuId, categoryId, input, addonIds);
    if (!id) throw new Error("Product did not save");
    if (costsAllowed) setRecipe({ id, name: input.name, ask: true });
  }

  async function updateProductWithAddons(
    id: string,
    input: Parameters<typeof editor.updateProduct>[1],
    addonIds: string[],
  ) {
    await editor.updateProduct(id, input, addonIds);
  }
}
