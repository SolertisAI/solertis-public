import type { Metadata } from "next";
import { fetchPublicRagBySlug } from "@/lib/serverApi";
import { RSlugClientPage } from "./RSlugClientPage";

const FALLBACK_TITLE = "Nodo RAG | Solertis";
const FALLBACK_DESCRIPTION =
  "Explora redes semánticas y nodos RAG públicos de código abierto en Solertis.";

function buildCleanDescription(raw?: string | null): string {
  const cleaned = (raw || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return FALLBACK_DESCRIPTION;
  if (cleaned.length <= 160) return cleaned;
  return `${cleaned.slice(0, 157).trimEnd()}...`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const rag = await fetchPublicRagBySlug(slug);
  const canonicalPath = `/r/${encodeURIComponent(slug)}`;

  if (!rag || !rag.title) {
    return {
      title: FALLBACK_TITLE,
      description: FALLBACK_DESCRIPTION,
      alternates: { canonical: canonicalPath },
      openGraph: {
        title: FALLBACK_TITLE,
        description: FALLBACK_DESCRIPTION,
        type: "article",
        url: canonicalPath,
      },
      twitter: {
        card: "summary_large_image",
        title: FALLBACK_TITLE,
        description: FALLBACK_DESCRIPTION,
      },
    };
  }

  const title = `${rag.title} | Solertis`;
  const description = buildCleanDescription(rag.short_description || rag.long_description);

  return {
    title,
    description,
    alternates: { canonical: canonicalPath },
    openGraph: {
      title,
      description,
      type: "article",
      url: canonicalPath,
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
    },
  };
}

/**
 * Ruta pública canónica por slug: `https://<dominio>/r/<slug>` (§2 del Plan Multi-Tenant).
 * El backend resuelve transparentemente tanto `slug` como `id` en `/api/rags/:id` y `/api/r/:slug`.
 */
export default async function PublicRagSlugRoute({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <RSlugClientPage slug={slug} />;
}
