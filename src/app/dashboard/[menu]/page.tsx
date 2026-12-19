import { unwrap } from "@/lib/ordering-data";
import { redirect } from "next/navigation";
import { can } from "@/lib/plan";
import { getPlan } from "@/lib/plan-server";
import { createClient } from "@/lib/supabase/server";
import { getMembership, MANAGES } from "@/lib/membership";
import MenuEditor from "@/components/dashboard/menu/MenuEditor.react-component";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog.react-component";
import { menuSlug } from "@/lib/slug";
import type { Menu } from "@/lib/types";
import type { StoredIconGroup } from "@/lib/icon-groups";
import type { StoredDietaryTag } from "@/lib/dietary";
import { currentUser } from "@/lib/current-user";

export const dynamic = "force-dynamic";

// /dashboard/{menu-name} — edit one menu's sections, products and extras.
export default async function MenuEditorPage({
  params,
}: {
  params: Promise<{ menu: string }>;
}) {
  const { menu: slug } = await params;
  const supabase = await createClient();
  const user = await currentUser();
  if (!user) redirect("/login");

  // Owners and managers may edit menus; kitchen goes back to its board.
  const membership = await getMembership();
  if (!membership) redirect("/dashboard");
  if (!MANAGES(membership.role)) redirect("/dashboard/orders");
  const restaurant = membership.restaurant;

  // The restaurant's own icon-picker groups travel with the editor: they are
  // theirs, and RLS already shows only the caller's restaurant's.
  const [menusRes, iconGroupsRes, dietaryRes] = await Promise.all([
    supabase
      .from("menus")
      .select("*")
      .eq("restaurant_id", restaurant.id)
      .order("sort_order"),
    supabase
      .from("icon_groups")
      .select(
        "id, variant, name, sort_order, items:icon_group_items(emoji, label, sort_order)",
      )
      .eq("restaurant_id", restaurant.id)
      .order("sort_order"),
    supabase
      .from("dietary_tags")
      .select("id, key, label, label_en, emoji, sort_order")
      .eq("restaurant_id", restaurant.id)
      .order("sort_order"),
  ]);

  // Unwrapped: a failed read of the menus sent the manager back to the
  // dashboard as though the menu they opened had been deleted.
  const menus = unwrap(menusRes, "the menus");
  const iconGroups = unwrap(iconGroupsRes, "the icon groups");
  const dietary = unwrap(dietaryRes, "the dietary tags");
  const menu = ((menus as Menu[]) ?? []).find(m => menuSlug(m.name) === slug);
  if (!menu) redirect("/dashboard");

  // Counting stock comes with a paid plan. The field stays on screen and
  // switched off, saying what unlocks it, rather than a number an owner can
  // type that nothing will ever act on.
  const plan = await getPlan(restaurant.id);
  const inventoryAllowed = plan ? can(plan.limits, "inventory") : false;

  return (
    <ConfirmProvider>
      <MenuEditor
        restaurant={restaurant}
        menuId={menu.id}
        menuName={menu.name}
        iconGroups={(iconGroups as StoredIconGroup[]) ?? []}
        dietaryTags={(dietary as StoredDietaryTag[]) ?? []}
        inventoryAllowed={inventoryAllowed}
        costsAllowed={plan ? can(plan.limits, "costs") : false}
      />
    </ConfirmProvider>
  );
}
