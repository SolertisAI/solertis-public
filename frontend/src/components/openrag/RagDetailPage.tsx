"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Star, GitFork, ArrowLeft } from "lucide-react";
import { ragService } from "@/services/ragService";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { RagNetwork } from "@/data/rags";
import { formatCount } from "@/lib/format";
import { DEFAULT_ACCENT, STATUS_COLORS } from "@/lib/theme";
import { useStarStatus } from "@/hooks/useStarStatus";

import dynamic from "next/dynamic";

const DataCardTab = dynamic(() => import("./tabs/DataCardTab").then(mod => mod.DataCardTab), {
  loading: () => <div className="p-8 text-center text-white/40 animate-pulse">Cargando Data Card...</div>
});
const CodeTab = dynamic(() => import("./tabs/CodeTab").then(mod => mod.CodeTab), {
  loading: () => <div className="p-8 text-center text-white/40 animate-pulse">Cargando Editor de Código...</div>
});
const DiscussionTab = dynamic(() => import("./tabs/DiscussionTab").then(mod => mod.DiscussionTab), {
  loading: () => <div className="p-8 text-center text-white/40 animate-pulse">Cargando Discusión...</div>
});
const ContributionTab = dynamic(() => import("./tabs/ContributionTab").then(mod => mod.ContributionTab), {
  loading: () => <div className="p-8 text-center text-white/40 animate-pulse">Cargando Contribuciones...</div>
});
const ForksTab = dynamic(() => import("./tabs/ForksTab").then(mod => mod.ForksTab), {
  loading: () => <div className="p-8 text-center text-white/40 animate-pulse">Cargando Forks...</div>
});

type TabId = "data-card" | "code" | "discussion" | "contribution" | "forks";

interface RagDetailPageProps {
  rag: RagNetwork;
  contributor: string;
  onBack: () => void;
  onFork?: (ragId: string) => void;
  onStarToggle?: (ragId: string, starred: boolean, newStars: number) => void;
}

export function RagDetailPage({
  rag,
  contributor,
  onBack,
  onFork,
  onStarToggle,
}: RagDetailPageProps) {
  const { user, profile, isGuest, requestLoginFromGuest } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<TabId>("data-card");
  const [statusOverride, setStatusOverride] = useState<{
    ragId: string;
    status: RagNetwork["status"];
  } | null>(null);
  const localRag: RagNetwork =
    statusOverride && statusOverride.ragId === rag.id
      ? { ...rag, status: statusOverride.status }
      : rag;
  const isOwner = Boolean(
    (localRag.creatorId && user?.id && localRag.creatorId === user.id) ||
      (profile?.username && localRag.owner === profile.username),
  );

  const accent = DEFAULT_ACCENT;
  const statusColor = STATUS_COLORS[localRag.status];

  const { starred, starCount, starLoading, toggleStar } = useStarStatus(localRag.id, rag.stars, onStarToggle);

  // Scroll to top on mount
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const tabs: { id: TabId; label: string }[] = [
    { id: "data-card", label: "Data Card" },
    { id: "code", label: "Code" },
    { id: "discussion", label: "Discussion" },
    { id: "contribution", label: "Contribution" },
    { id: "forks", label: "Fork's" },
  ];

  const handleBack = () => {
    if (isGuest) router.push("/?explore=1");
    else onBack();
  };

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      {/* Accent top stripe */}
      <div
        className="h-1 w-full"
        style={{
          background: `linear-gradient(90deg, transparent, ${accent}, transparent)`,
        }}
      />

      {/* Top nav bar with back button */}
      <div className="sticky top-0 z-50 border-b border-white/5 bg-[#050506]/85 backdrop-blur-xl">
        <div className="w-full flex items-center justify-between px-4 py-3 md:px-12 lg:px-16 xl:px-20">
          <button
            onClick={handleBack}
            className="mono flex items-center gap-2 border border-white/10 bg-black/40 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
          >
            <ArrowLeft className="h-4 w-4" /> Volver al Dashboard
          </button>
          <div className="mono flex items-center gap-3 text-[9px] uppercase tracking-widest text-white/30">
            <span>Protocol:</span>
            <span className="text-[var(--accent-cyan)]">NODE_DETAIL</span>
            <span>·</span>
            <span className={user ? "text-[var(--accent-green)]" : "text-white/50"}>
              {user ? "AUTHORIZED" : "PUBLIC"}
            </span>
            {isGuest && (
              <>
                <span className="border border-[var(--accent-amber)]/40 bg-[var(--accent-amber)]/10 px-2 py-0.5 font-bold text-[var(--accent-amber)]">
                  {t("guest.badge.readonly")}
                </span>
                <button
                  onClick={() => requestLoginFromGuest()}
                  className="border border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 px-2 py-1 font-bold text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20"
                >
                  {t("guest.loginButton")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Header section: breadcrumb + title + meta */}
      <div className="w-full px-4 pt-8 md:px-12 lg:px-16 xl:px-20">
        <div className="mb-2 flex items-center gap-2 mono text-[10px] uppercase tracking-widest text-white/40">
          <button onClick={handleBack} className="cursor-pointer hover:text-[var(--accent-cyan)]">
            Dashboard
          </button>
          <span>/</span>
          <span style={{ color: accent }}>{localRag.category}</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-grow">
            <h1
              className="pixel-clean text-3xl uppercase tracking-tight md:text-5xl"
              style={{ color: "white" }}
            >
              {localRag.title}
            </h1>
            <p className="mono mt-2 text-xs text-[var(--accent-cyan)] opacity-70 md:text-sm">
              {">> "}
              {localRag.shortDescription}
            </p>

            {/* Tags row */}
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {/* Status dot */}
              <span
                className="mono flex items-center gap-1.5 border px-2 py-0.5 text-[8px] uppercase tracking-widest"
                style={{ color: statusColor, borderColor: `${statusColor}40`, background: `${statusColor}10` }}
              >
                <span className="pulse-dot h-1.5 w-1.5 rounded-full" style={{ backgroundColor: statusColor }} />
                {localRag.status}
              </span>
              {localRag.tags.map((tag) => (
                <span
                  key={tag}
                  className="mono border border-white/8 bg-black/40 px-2 py-0.5 text-[8px] uppercase tracking-wider text-white/50"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>

          {/* Right: stars + forks */}
          <div className="flex flex-col items-center gap-2">
            {/* Star button — toggle like YouTube */}
            <button
              onClick={toggleStar}
              disabled={starLoading}
              title={starred ? "Quitar estrella" : "Dar estrella"}
              className={`mono flex items-center gap-1 border px-2 py-1 text-xs font-bold transition-all hover:scale-105 active:scale-95 disabled:opacity-50 ${
                starred
                  ? "border-[var(--accent-amber)] bg-[var(--accent-amber)]/15 text-[var(--accent-amber)]"
                  : "border-white/20 bg-white/5 text-white/50 hover:border-[var(--accent-amber)] hover:text-[var(--accent-amber)]"
              }`}
            >
              <Star className={`h-3 w-3 transition-all ${starred ? "fill-current" : ""}`} />
              {formatCount(starCount)}
            </button>
            <div className="mono flex items-center gap-1 border border-white/10 px-2 py-1 text-[10px] text-white/40">
              <GitFork className="h-3 w-3" />
              {localRag.forks}
            </div>
          </div>
        </div>
      </div>

      {/* Tab bar */}
      <div className="sticky top-[49px] z-40 mt-6 border-b border-white/10 bg-[#050506]/85 backdrop-blur-xl">
        <div className="w-full flex gap-6 overflow-x-auto px-4 md:px-12 lg:px-16 xl:px-20 cyber-scroll">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`mono flex flex-shrink-0 items-center gap-2 whitespace-nowrap border-b-2 py-3 px-1 text-xs font-bold transition-colors ${
                activeTab === tab.id
                  ? "border-[var(--accent-cyan)] text-[var(--accent-cyan)]"
                  : "border-transparent text-white/50 hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab content */}
      <main className="w-full px-4 py-8 md:px-12 lg:px-16 xl:px-20">
        {activeTab === "data-card" && <DataCardTab rag={localRag} onStatusChange={(newStatus) => {
          setStatusOverride({ ragId: localRag.id, status: newStatus as RagNetwork["status"] });
        }} />}
        {activeTab === "code" && <CodeTab ragId={localRag.id} />}
        {activeTab === "discussion" && <DiscussionTab ragId={localRag.id} />}
        {activeTab === "contribution" && (
          <ContributionTab
            ragId={localRag.id}
            ragTitle={localRag.title}
            category={localRag.category}
            contributor={contributor}
            isOwner={isOwner}
          />
        )}
        {activeTab === "forks" && <ForksTab ragId={localRag.id} onFork={onFork} />}
      </main>
    </div>
  );
}
