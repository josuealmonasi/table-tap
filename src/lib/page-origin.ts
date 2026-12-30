import { headers } from "next/headers";

/** The site's absolute base, so a link or QR made on a page opens the site it was made on. */
export async function pageOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
