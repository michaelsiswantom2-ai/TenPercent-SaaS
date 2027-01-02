/** Public origin for canonical links, JSON-LD and the sitemap. Read at build time, so no `env()`. */
export const SITE_URL = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
