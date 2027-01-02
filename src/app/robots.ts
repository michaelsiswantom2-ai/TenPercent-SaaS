import type { MetadataRoute } from "next";
import { SITE_URL } from "./(site)/site-url";

const SIGNED_IN = ["/jobs", "/contractors", "/import", "/export", "/accounting", "/billing", "/settings", "/welcome"];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: [...SIGNED_IN, "/api"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
