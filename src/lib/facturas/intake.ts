import type { createAdminClient } from "@/lib/supabase/admin";

export const FACTURA_CONTACT_MAX = 160;

export interface FacturaIntakeSetting {
  /** False: the restaurant takes invoice requests somewhere else. */
  open: boolean;
  /** What the customer reads instead of the form: a phone, an email, a web page. */
  contact: string | null;
  name: string;
}

/** The restaurant's own choice. Null when there is no such restaurant. */
export async function readFacturaIntake(
  db: ReturnType<typeof createAdminClient>, restaurantId: string,
): Promise<FacturaIntakeSetting | null> {
  const { data, error } = await db.from("restaurants").select("name, factura_requests_enabled, factura_contact")
    .eq("id", restaurantId).maybeSingle();
  if (error) throw new Error("Could not read the invoice setting");
  return data ? { open: data.factura_requests_enabled !== false, contact: data.factura_contact ?? null, name: data.name } : null;
}
