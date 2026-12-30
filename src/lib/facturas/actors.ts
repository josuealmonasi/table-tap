import { canonicalUuid } from "@/lib/uuid";
import type { FacturasStaff } from "./staff";

/** Who did each step, by name: the history stores only the login's id. */
export async function invoiceActorNames({ db, restaurant }: FacturasStaff, actors: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(actors.filter(actor => canonicalUuid(actor) !== null))];
  if (ids.length === 0) return {};
  const [profiles, staff] = await Promise.all([
    db.from("profiles").select("user_id, full_name").in("user_id", ids),
    db.from("staff").select("user_id, email").eq("restaurant_id", restaurant.id).in("user_id", ids),
  ]);
  if (profiles.error || staff.error) throw new Error("Could not read who worked on the invoice");
  const names: Record<string, string> = {};
  for (const row of staff.data ?? []) names[row.user_id] = row.email;
  for (const row of profiles.data ?? []) if (row.full_name.trim()) names[row.user_id] = row.full_name.trim();
  return names;
}
