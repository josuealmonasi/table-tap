/** Turn a menu name into a URL slug, e.g. "Weekend Brunch" → "weekend-brunch". */
export function menuSlug(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "menu";
  // The fixed invoices route would otherwise hide an existing menu with this name.
  return slug === "facturas" ? "~facturas" : slug;
}
