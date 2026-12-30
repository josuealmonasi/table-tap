import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

/** What a search engine may read: the public pages, never a panel or an order. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/auth/", "/dashboard", "/order", "/tickets", "/cuenta"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
