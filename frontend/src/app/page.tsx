"use client";

import { useMemo, useState, useEffect, Suspense } from "react";
import { toast } from "sonner";
import { useRouter, useSearchParams } from "next/navigation";
import { buildAvatarUrl } from "@/data/profile";
import { parseTimeAgoToMinutes } from "@/lib/format";
import { computeHotnessScore } from "@/lib/ranking";
import { Header } from "@/components/openrag/Header";
import { BrandSlider } from "@/components/openrag/BrandSlider";
import { RagSection } from "@/components/openrag/RagSection";
import { EmptyState } from "@/components/openrag/EmptyState";
import { Footer } from "@/components/openrag/Footer";
import dynamic from "next/dynamic";

const AuthPage = dynamic(() => import("@/components/openrag/AuthPage").then(m => m.AuthPage), {
  loading: () => <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]"><span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" /></div>,
});
const ConsumerContributorView = dynamic(() => import("@/components/openrag/ConsumerContributorView").then(m => m.ConsumerContributorView), {
  loading: () => <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]"><span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" /></div>,
});
const LandingPage = dynamic(() => import("@/components/landing/LandingPage").then(m => m.LandingPage), {
  loading: () => <div className="flex min-h-screen items-center justify-center bg-[var(--bg-deep)]"><span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" /></div>,
});
import { useAuth } from "@/context/AuthContext";
import { useRags, useTopCompetitions, useTopTrending } from "@/hooks/useRagQueries";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useLanguage } from "@/context/LanguageContext";
import { apiRequest } from "@/services/apiClient";

function HomePageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, profile, loading, workspaceMode, setWorkspaceMode, openGuestAuthPrompt } = useAuth();
  const { t } = useLanguage();
  // Flags reactivos derivados de la URL (`?auth=1` / `?explore=1`) + estado local.
  // `useSearchParams` reacciona a `router.push` sobre la misma ruta, a diferencia de
  // un `useEffect([])` que sólo corría en el montaje (el botón LOGIN no hacía nada).
  const [enteredExplorerState, setEnteredExplorer] = useState<boolean>(false);
  const [showAuthState, setShowAuth] = useState<boolean>(false);
  const showAuth = showAuthState || searchParams.has("auth");
  const enteredExplorer = enteredExplorerState || searchParams.has("explore");
  const catalogEnabled = Boolean(user) || enteredExplorer;
  const { data: ragNetworks = [], isLoading } = useRags({ enabled: catalogEnabled });
  const { data: topCompetitions = [] } = useTopCompetitions(4, { enabled: catalogEnabled });
  const { data: topTrending = [] } = useTopTrending(4, { enabled: catalogEnabled });
  const queryClient = useQueryClient();

  // === State ===
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search);
    }, 300);
    return () => clearTimeout(handler);
  }, [search]);
  
  // Community MCPs search for consumers/contributors
  const { data: communityMcps = [] } = useQuery({
    queryKey: ["mcp-search", debouncedSearch],
    queryFn: async () => {
      const res = await apiRequest<{ data: any[] }>(`/mcp/search`, {
        query: { q: debouncedSearch.trim() },
      });
      return res.data || [];
    },
    enabled: workspaceMode === "consumidor",
  });

  // === Derived: filtered + sorted RAGs ===
  const filteredRags = useMemo(() => {
    const normalize = (s: string) =>
      s
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/\p{M}/gu, "");
    const q = normalize(search);
    let list = ragNetworks.filter((r) => {
      // Text match
      if (q) {
        const haystackFields = [
          r.title,
          r.shortDescription,
          r.longDescription,
          r.owner,
          r.category,
          r.dbEngine,
          r.embeddingModel,
          r.inferenceModel,
          ...r.tags,
          ...r.tools,
        ];
        const haystack = normalize(haystackFields.join(" "));
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    // Default sort by hotness
    list = [...list].sort(
      (a, b) => computeHotnessScore(b.stars, b.forks) - computeHotnessScore(a.stars, a.forks),
    );
    return list;
  }, [search, ragNetworks]);

  const combinedNodes = useMemo(() => {
    const ragItems = filteredRags.map((r) => ({ ...r, nodeType: "rag" as const }));
    const mcpItems = (communityMcps || []).map((m: any) => ({
      id: m.id,
      nodeType: "mcp" as const,
      title: m.title,
      tool_name: m.tool_name,
      tool_description: m.tool_description,
      shortDescription: m.tool_description || m.description,
      description: m.description,
      price_per_call_cents: m.price_per_call_cents || 0,
      creator_username: m.creator_username,
      owner: m.creator_username,
      tags: m.tags || [m.tool_name],
      category: "MCP Node",
      stars: 0,
      forks: 0,
      votes: m.votes ?? null,
    }));

    return [...ragItems, ...mcpItems];
  }, [filteredRags, communityMcps]);

  const yourRags = useMemo(
    () => filteredRags.filter((r) => profile && r.owner === profile.username),
    [filteredRags, profile],
  );

  // Fallback: si los endpoints dedicados no están disponibles aún (migración no aplicada),
  // derivar competitions y trending de la data general
  const competitions = useMemo(() => {
    if (topCompetitions.length > 0) return topCompetitions;
    return ragNetworks
      .filter((r) => r.isCompetition && ((r.rewardPoolCents ?? 0) > 0 || r.competitionPrize))
      .sort((a, b) => (b.rewardPoolCents || 0) - (a.rewardPoolCents || 0) || b.stars - a.stars)
      .slice(0, 4);
  }, [topCompetitions, ragNetworks]);

  const trending = useMemo(() => {
    if (topTrending.length > 0) return topTrending;
    return ragNetworks
      .sort((a, b) => b.stars - a.stars || b.forks - a.forks)
      .slice(0, 4);
  }, [topTrending, ragNetworks]);

  // If user is searching, show flat results instead of sections
  const isFiltering = search.trim().length > 0;

  // === Loading Screen ===
  if (loading || (user && !profile)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#050506]">
        <div className="flex flex-col items-center gap-3">
          <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
          <span className="mono text-[9px] uppercase tracking-widest text-white/40">
            {t("common.loading")}
          </span>
        </div>
      </div>
    );
  }

  const headerEl = (
    <Header
      search={search}
      onSearchChange={setSearch}
      workspaceMode={workspaceMode}
      onWorkspaceModeChange={setWorkspaceMode}
      onAvatarClick={
        user && profile
          ? () => router.push(`/profile/${profile.username}`)
          : () => openGuestAuthPrompt("guest.reason.profile")
      }
      avatarUrl={
        user && profile
          ? buildAvatarUrl(profile.avatarStyle, profile.avatarSeed, "000000", profile.avatarUrl)
          : ""
      }
      onNewNode={
        user ? () => router.push("/create") : () => openGuestAuthPrompt("guest.reason.newNode")
      }
    />
  );

  // === Not Logged In — Landing Page / Auth / Guest Explorer ===
  if (!user) {
    if (showAuth) {
      return <AuthPage />;
    }
    if (!enteredExplorer) {
      return (
        <LandingPage
          onEnter={() => setShowAuth(true)}
          onExploreNetwork={() => setEnteredExplorer(true)}
        />
      );
    }
    // `enteredExplorer === true` → cae al render de vistas en modo invitado con header seguro.
  }

  // === Consumidor / Contribuidor Screens ===
  if (workspaceMode === "consumidor" || workspaceMode === "contribuidor") {
    return (
      <div className="flex min-h-screen flex-col bg-[var(--bg-deep)]">
        {headerEl}
        <ConsumerContributorView
          workspaceMode={workspaceMode}
          rags={combinedNodes}
          searchQuery={search}
          setSearchQuery={setSearch}
          onStarToggle={(id) => {
            queryClient.invalidateQueries({ queryKey: ["rags"] });
            queryClient.invalidateQueries({ queryKey: ["rag", id] });
          }} 
        />
        <Footer />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-deep)]">
      {headerEl}

      <BrandSlider />

      <div className="w-full flex-grow">
        <div className="flex-1 flex flex-col min-w-0">
          <main className="w-full flex-grow px-4 py-10 md:px-12 lg:px-16 xl:px-20">
            {isLoading ? (
              <div className="flex justify-center py-20">
                <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
              </div>
            ) : filteredRags.length === 0 ? (
              <EmptyState query={search || "current filters"} />
            ) : isFiltering ? (
              // Flat search-results view
              <RagSection
                title={t("home.dash.searchResults")}
                subtitle={t("home.dash.searchResultsSub")}
                icon="trending"
                rags={filteredRags}
                onSelect={(rag) => router.push(`/rag/${rag.id}`)}
              />
            ) : (
              // Default sections
              <>
                <RagSection
                  title={t("home.dash.yourRags")}
                  subtitle={t("home.dash.yourRagsSub")}
                  icon="owned"
                  rags={yourRags}
                  onSelect={(rag) => router.push(`/rag/${rag.id}`)}
                />
                <RagSection
                  title={t("home.dash.competitions")}
                  subtitle={t("home.dash.competitionsSub")}
                  icon="competition"
                  rags={competitions}
                  onSelect={(rag) => router.push(`/rag/${rag.id}`)}
                />
                <RagSection
                  title={t("home.dash.trending")}
                  subtitle={t("home.dash.trendingSub")}
                  icon="trending"
                  rags={trending}
                  onSelect={(rag) => router.push(`/rag/${rag.id}`)}
                />
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

function HomeLoadingFallback() {
  const { t } = useLanguage();
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#050506]">
      <div className="flex flex-col items-center gap-3">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
        <span className="mono text-[9px] uppercase tracking-widest text-white/40">
          {t("common.loading")}
        </span>
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<HomeLoadingFallback />}>
      <HomePageContent />
    </Suspense>
  );
}
