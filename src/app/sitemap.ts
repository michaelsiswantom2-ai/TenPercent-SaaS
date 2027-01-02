import type { MetadataRoute } from "next";
import { allStateRules, stateSlug } from "@/data/states";
import { SITE_URL } from "./(site)/site-url";

const PAGES = ["/", "/guides", "/guides/how-to-collect-retainage", "/guides/retainage-release-letter", "/terms", "/privacy"];

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    ...PAGES.map((path) => ({ url: `${SITE_URL}${path}` })),
    // Unconfirmed states are noindex, so they stay out.
    ...allStateRules()
      .filter((r) => r.confidence !== "low")
      .map((r) => ({ url: `${SITE_URL}/guides/${stateSlug(r)}`, lastModified: r.asOf })),
  ];
}
