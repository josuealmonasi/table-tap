/** Turn a menu name into a URL slug, e.g. "Weekend Brunch" → "weekend-brunch". */
export function menuSlug(name: string): string {
  // "Menú" is "menu", not "men": the accent goes, the letter stays.
  const plain = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const slug = plain.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "menu";
  // The fixed invoices route would otherwise hide an existing menu with this name.
  return slug === "facturas" ? "~facturas" : slug;
}
