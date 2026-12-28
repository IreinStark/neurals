/** The site's public name and address, for titles, share previews, robots.txt and the sitemap. */
export const SITE_NAME = "Neural Style";
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://neurals-mauve.vercel.app").replace(/\/$/, "");
export const SUPPORT_URL = "https://github.com/IreinStark/neurals/issues";
/** Vercel's preview copies must stay out of search results. */
export const isPublicSite = !process.env.VERCEL_ENV || process.env.VERCEL_ENV === "production";
