import type { MetadataRoute } from "next";
import { fetchPublicSitemapRags } from "@/lib/serverApi";

const STATIC_ROUTES: Array<{
  path: string;
  changeFrequency: NonNullable<MetadataRoute.Sitemap[number]["changeFrequency"]>;
  priority: number;
}> = [
  { path: "/", changeFrequency: "daily", priority: 1.0 },
  { path: "/docs", changeFrequency: "weekly", priority: 0.9 },
  { path: "/early-adopter", changeFrequency: "monthly", priority: 0.7 },
  { path: "/terminos", changeFrequency: "monthly", priority: 0.4 },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = (
    process.env.NEXT_PUBLIC_SITE_URL || "https://www.solertis.dev"
  ).replace(/\/+$/, "");

  const seen = new Set<string>();
  const entries: MetadataRoute.Sitemap = [];

  for (const route of STATIC_ROUTES) {
    const url = `${siteUrl}${route.path}`;
    seen.add(url);
    entries.push({
      url,
      changeFrequency: route.changeFrequency,
      priority: route.priority,
    });
  }

  const publicRags = await fetchPublicSitemapRags();
  for (const item of publicRags) {
    const url = `${siteUrl}/r/${encodeURIComponent(item.slug)}`;
    if (seen.has(url)) continue;
    seen.add(url);

    const parsedDate =
      item.updatedAt && !Number.isNaN(Date.parse(item.updatedAt))
        ? new Date(item.updatedAt)
        : undefined;

    entries.push({
      url,
      ...(parsedDate ? { lastModified: parsedDate } : {}),
      changeFrequency: "weekly",
      priority: 0.8,
    });
  }

  return entries;
}
