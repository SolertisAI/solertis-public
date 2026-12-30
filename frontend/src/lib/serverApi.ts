const DEFAULT_SERVER_API_BASE_URL = "https://api.solertis.dev/api";
const SERVER_API_TIMEOUT_MS = 2500;
const SERVER_API_REVALIDATE_SECONDS = 300;

export interface PublicRagMetadataPayload {
  id: string;
  slug?: string | null;
  title?: string | null;
  short_description?: string | null;
  long_description?: string | null;
  visibility?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

export interface PublicSitemapRagEntry {
  slug: string;
  updatedAt?: string;
}

/**
 * Resolves the absolute backend API base URL for Server Components, Route Handlers,
 * and build-time metadata/sitemap generation.
 */
export function getServerApiBaseUrl(): string {
  const raw =
    process.env.INTERNAL_API_BASE_URL ||
    process.env.NEXT_PUBLIC_API_BASE_URL ||
    "";
  const trimmed = raw.trim().replace(/\/+$/, "");

  if (trimmed && /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return DEFAULT_SERVER_API_BASE_URL;
}

/**
 * Fetches public RAG metadata by slug or ID using ISR caching and a strict timeout.
 * Never throws so SSR/CI builds degrade gracefully if the backend is unavailable.
 */
export async function fetchPublicRagBySlug(
  slug: string
): Promise<PublicRagMetadataPayload | null> {
  const cleanSlug = (slug || "").trim();
  if (!cleanSlug) return null;

  try {
    const base = getServerApiBaseUrl();
    const res = await fetch(`${base}/rags/${encodeURIComponent(cleanSlug)}`, {
      next: { revalidate: SERVER_API_REVALIDATE_SECONDS },
      signal: AbortSignal.timeout(SERVER_API_TIMEOUT_MS),
    });

    if (!res.ok) return null;

    const json = (await res.json()) as { data?: PublicRagMetadataPayload | null } | null;
    const rag = json?.data ?? null;
    if (!rag || typeof rag !== "object") return null;

    return rag;
  } catch {
    return null;
  }
}

/**
 * Fetches the lightweight public RAG list from `/rags/dashboard` for sitemap generation.
 * Never throws so CI builds stay green even when the API is unreachable.
 */
export async function fetchPublicSitemapRags(): Promise<PublicSitemapRagEntry[]> {
  try {
    const base = getServerApiBaseUrl();
    const res = await fetch(`${base}/rags/dashboard`, {
      next: { revalidate: SERVER_API_REVALIDATE_SECONDS },
      signal: AbortSignal.timeout(SERVER_API_TIMEOUT_MS),
    });

    if (!res.ok) return [];

    const json = (await res.json()) as { data?: unknown } | null;
    const rows = Array.isArray(json?.data) ? json.data : [];
    const seen = new Set<string>();
    const entries: PublicSitemapRagEntry[] = [];

    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const item = row as PublicRagMetadataPayload;
      if (item.visibility === "private") continue;

      const candidateSlug =
        typeof item.slug === "string" && item.slug.trim()
          ? item.slug.trim()
          : typeof item.id === "string" && item.id.trim()
            ? item.id.trim()
            : null;

      if (!candidateSlug || seen.has(candidateSlug)) continue;
      seen.add(candidateSlug);

      const updatedAt =
        typeof item.updated_at === "string" && item.updated_at.trim()
          ? item.updated_at
          : typeof item.created_at === "string" && item.created_at.trim()
            ? item.created_at
            : undefined;

      entries.push(updatedAt ? { slug: candidateSlug, updatedAt } : { slug: candidateSlug });
    }

    return entries;
  } catch {
    return [];
  }
}
