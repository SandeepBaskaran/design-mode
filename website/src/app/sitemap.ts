import type { MetadataRoute } from "next";

import { posts } from "@/content/blog";
import { comparisons, isComparisonIndexable } from "@/content/comparisons";

const BASE = "https://designmode.app";

const LATEST_RELEASE_DATE = "2026-12-03";

const staticRoutes = [
  { path: "/", changeFrequency: "weekly", priority: 1, lastModified: LATEST_RELEASE_DATE },
  { path: "/demo", changeFrequency: "monthly", priority: 0.9, lastModified: LATEST_RELEASE_DATE },
  { path: "/mcp", changeFrequency: "monthly", priority: 0.9, lastModified: LATEST_RELEASE_DATE },
  { path: "/privacy", changeFrequency: "monthly", priority: 0.5, lastModified: "2026-11-28" },
  { path: "/solutions", changeFrequency: "monthly", priority: 0.9, lastModified: LATEST_RELEASE_DATE },
  { path: "/compare", changeFrequency: "monthly", priority: 0.9, lastModified: LATEST_RELEASE_DATE },
  { path: "/changelog", changeFrequency: "weekly", priority: 0.7, lastModified: LATEST_RELEASE_DATE },
  { path: "/blog", changeFrequency: "weekly", priority: 0.7, lastModified: LATEST_RELEASE_DATE },
] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const staticEntries: MetadataRoute.Sitemap = staticRoutes.map((route) => ({
    url: `${BASE}${route.path}`,
    lastModified: route.lastModified,
    changeFrequency: route.changeFrequency,
    priority: route.priority,
  }));

  const blogEntries: MetadataRoute.Sitemap = posts.map((post) => ({
    url: `${BASE}/blog/${post.slug}`,
    lastModified: post.dateModified ?? post.datePublished,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  const comparisonEntries: MetadataRoute.Sitemap = comparisons
    .filter(isComparisonIndexable)
    .map((comparison) => ({
      url: `${BASE}/compare/${comparison.slug}`,
      lastModified: comparison.research?.checkedOn.includes("December 2026")
        ? LATEST_RELEASE_DATE
        : undefined,
      changeFrequency: "monthly",
      priority: 0.6,
    }));

  return [
    ...staticEntries,
    ...blogEntries,
    ...comparisonEntries,
  ];
}
