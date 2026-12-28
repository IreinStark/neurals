import type { MetadataRoute } from "next";
import { SITE_URL, isPublicSite } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  if (!isPublicSite) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/accounts/", "/board/", "/dev", "/media/"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
