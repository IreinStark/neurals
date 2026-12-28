import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/boards", "/benchmarks", "/privacy"].map((path) => ({ url: `${SITE_URL}${path}`, lastModified: new Date() }));
}
