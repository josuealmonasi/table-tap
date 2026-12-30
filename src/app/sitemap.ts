import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

/** Our own public pages. A restaurant's menu is the restaurant's to publish. */
export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/signup", "/terminos", "/privacidad"].map(path => ({ url: `${SITE_URL}${path || "/"}` }));
}
