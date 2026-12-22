"use client";

import { buildAvatarUrl } from "@/data/profile";

/**
 * ForksTab — Lista de forks de un RAG node.
 *
 * Mejoras v2:
 *  - Likes por fork (toggle heart, igual al sistema de estrellas).
 *  - Filtros funcionales: All Forks | Your Forks | Recently Updated | Most Active.
 *  - Búsqueda conectada al pipeline de filtrado.
 *  - Sort togglable: Newest / Most Liked.
 */

import { useState, useEffect, useCallback } from "react";
import { Search, SlidersHorizontal, Heart, ChevronDown, Plus, GitFork } from "lucide-react";
import { useRouter } from "next/navigation";
import { ragService } from "@/services/ragService";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { apiRequest } from "@/services/apiClient";
import { useForks } from "@/hooks/useForks";
import { useLanguage } from "@/context/LanguageContext";
import type { ApiRagNode } from "@/types/api";

// ─── Types ────────────────────────────────────────────────────────────────────
type ForkFilter = "all" | "yours" | "recent" | "active";
type ForkSort   = "newest" | "most-liked";

const STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  active:   { label: "Active",   color: "var(--accent-green)" },
  stale:    { label: "Stale",    color: "#9ca3af" },
  online:   { label: "Online",   color: "var(--accent-green)" },
  degraded: { label: "Degraded", color: "var(--accent-amber)" },
  syncing:  { label: "Syncing",  color: "var(--accent-cyan)" },
  archived: { label: "Archived", color: "#9ca3af" },
};

// ─── Per-fork like state ──────────────────────────────────────────────────────
interface ForkLikeState {
  liked: boolean;
  likes: number;
  loading: boolean;
}

// ─── Component ────────────────────────────────────────────────────────────────
export function ForksTab({
  ragId,
  onFork,
}: {
  ragId: string;
  onFork?: (id: string) => void;
}) {
  const { t } = useLanguage();
  const router = useRouter();
  const { profile } = useAuth();
  const { requireAuth } = useGuestGuard();
  const currentUserId = profile?.id;
  const { data: forks = [], isLoading: loading } = useForks(ragId);

  const [search, setSearch]   = useState("");
  const [filter, setFilter]   = useState<ForkFilter>("all");
  const [sortBy, setSortBy]   = useState<ForkSort>("newest");
  const [likeStates, setLikeStates] = useState<Record<string, ForkLikeState>>({});

  // Initialize like states when forks load
  useEffect(() => {
    const initialStates: Record<string, ForkLikeState> = {};
    forks.forEach((fk) => {
      initialStates[fk.id] = { liked: false, likes: 0, loading: false };
    });
    setLikeStates(initialStates);
    if (profile?.id) {
      forks.forEach((fk) => fetchLikeStatus(fk.id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forks.length, ragId, !!profile?.id]);

  // ── Fetch like status for a fork ────────────────────────────────────────

  // ── Fetch like status for a single fork ──────────────────────────────────
  const fetchLikeStatus = useCallback(async (forkId: string) => {
    try {
      const res = await apiRequest<{ data: { liked: boolean; likes: number } }>(
        `/rags/${ragId}/forks/${forkId}/like`,
      );
      setLikeStates((prev) => ({
        ...prev,
        [forkId]: { liked: res.data.liked, likes: res.data.likes, loading: false },
      }));
    } catch {
      // silently ignore — likes are non-critical
    }
  }, [ragId]);

  // ── Toggle like on a fork ─────────────────────────────────────────────────
  const handleToggleLike = useCallback(async (forkId: string) => {
    if (!requireAuth("guest.reason.forkLike")) return;
    const current = likeStates[forkId];
    if (!current || current.loading) return;

    // Optimistic update
    const optimistic: ForkLikeState = {
      liked:   !current.liked,
      likes:   current.liked ? current.likes - 1 : current.likes + 1,
      loading: true,
    };
    setLikeStates((prev) => ({ ...prev, [forkId]: optimistic }));

    try {
      const res = await apiRequest<{ data: { liked: boolean; likes: number } }>(
        `/rags/${ragId}/forks/${forkId}/like`,
        { method: "POST" },
      );
      setLikeStates((prev) => ({
        ...prev,
        [forkId]: { liked: res.data.liked, likes: res.data.likes, loading: false },
      }));
    } catch {
      // Revert on error
      setLikeStates((prev) => ({ ...prev, [forkId]: { ...current, loading: false } }));
    }
  }, [likeStates, ragId, profile?.id]);

  // ── Filter + sort pipeline ────────────────────────────────────────────────
  const filtered = forks
    .filter((fk) => {
      // Text search
      const name = (fk.title || fk.name || "").toLowerCase();
      if (search && !name.includes(search.toLowerCase())) return false;

      if (filter === "yours") {
        // Forks cuyo creator_id o creator.id coincide con el usuario actual.
        // Exige sesión: evita el falso positivo `undefined === undefined` para invitados.
        return Boolean(currentUserId) && (
          (fk as any).creator_id === currentUserId ||
          (fk as any).creator?.id === currentUserId ||
          (fk as any).owner_id === currentUserId
        );
      }
      if (filter === "recent") {
        // All forks — sort takes care of ordering; no additional filter
        return true;
      }
      if (filter === "active") {
        // Forks with status online/active/syncing
        return ["online", "active", "syncing"].includes(fk.status || "");
      }
      return true; // "all"
    })
    .sort((a, b) => {
      if (sortBy === "most-liked") {
        const likesA = likeStates[a.id]?.likes ?? 0;
        const likesB = likeStates[b.id]?.likes ?? 0;
        return likesB - likesA;
      }
      // "newest" or "recent" — descending by updated_at
      return new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime();
    });

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="pb-20">
      <div className="mb-6 flex items-center justify-between">
        <h2 className="pixel-clean text-2xl uppercase tracking-wider">
          Project Forks
        </h2>
        <button
          onClick={() => { if (requireAuth("guest.reason.fork") && onFork) onFork(ragId); }}
          className="mono flex items-center gap-2 border border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 px-4 py-2 text-xs font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20"
        >
          <Plus className="h-4 w-4" /> {t("tabs.forks.createFork")}
        </button>
      </div>

      {/* Search */}
      <div className="mb-6 flex items-center border border-white/10 bg-black/50 px-4 py-3 transition-colors focus-within:border-[var(--accent-cyan)]">
        <Search className="mr-3 h-5 w-5 text-white/40" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("tabs.forks.searchPlaceholder")}
          className="mono w-full bg-transparent text-sm text-white placeholder:text-white/30 focus:outline-none"
        />
        <button className="mono ml-4 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-white/50 transition-colors hover:text-[var(--accent-cyan)]">
          <SlidersHorizontal className="h-4 w-4" /> Filters
        </button>
      </div>

      {/* Sub-nav */}
      <div className="mb-6 flex items-center justify-between border-b border-white/10 pb-2">
        <div className="cyber-scroll flex gap-6 overflow-x-auto text-[10px] font-bold uppercase tracking-widest md:text-xs">
          {(
            [
              ["all",    "All Forks"],
              ["yours",  "Your Forks"],
              ["recent", "Recently Updated"],
              ["active", "Most Active"],
            ] as const
          ).map(([key, label]) => (
            <span
              key={key}
              onClick={() => {
                setFilter(key);
                // When switching to "recent", force newest sort
                if (key === "recent") setSortBy("newest");
              }}
              className={`cursor-pointer border-b-2 pb-2 whitespace-nowrap transition-colors ${
                filter === key
                  ? "border-[var(--accent-cyan)] text-[var(--accent-cyan)]"
                  : "border-transparent text-white/40 hover:text-white"
              }`}
            >
              {label}
            </span>
          ))}
        </div>
        <div
          onClick={() => setSortBy((s) => s === "newest" ? "most-liked" : "newest")}
          className="flex cursor-pointer items-center gap-1 whitespace-nowrap text-[10px] font-bold uppercase tracking-widest text-white/60 hover:text-white md:text-xs"
        >
          {sortBy === "most-liked" ? "Most Liked" : "Newest"}
          <ChevronDown className={`h-4 w-4 transition-transform ${sortBy === "newest" ? "rotate-180" : ""}`} />
        </div>
      </div>

      {/* Fork list */}
      <div className="flex flex-col gap-3">
        {loading ? (
          <div className="mono py-12 text-center text-xs tracking-widest text-white/40 uppercase">
            {t("tabs.forks.loading")}
          </div>
        ) : filtered.length === 0 ? (
          <div className="mono py-12 text-center text-xs tracking-widest text-white/40 uppercase">
            {t("tabs.forks.noForks")}{filter !== "all" ? t("tabs.forks.noForksFilter") : t("tabs.forks.noForksYet")}
          </div>
        ) : (
          filtered.map((fk) => {
            const cfg = STATUS_CONFIG[fk.status || "active"] || STATUS_CONFIG.active;
            const creator = (fk as any).creator || {};
            const likeState = likeStates[fk.id] || { liked: false, likes: 0, loading: false };

            return (
              <div
                key={fk.id}
                className="group flex cursor-pointer items-center gap-4 border border-white/5 bg-[#111114] p-4 transition-all hover:border-[var(--accent-cyan)] hover:bg-[#16161b] rounded-sm"
                onClick={() => {
                  router.push(`/rag/${fk.id}`);
                }}
              >
                {/* Avatar */}
                <div
                  className="h-10 w-10 flex-shrink-0 overflow-hidden rounded-full border md:h-12 md:w-12"
                  style={{ borderColor: `${cfg.color}30` }}
                >
                  <img
                    src={buildAvatarUrl((creator.avatar_style || "avataaars") as any, creator.avatar_seed || "default", "000000", creator.avatar_url)}
                    alt="User Avatar"
                    className="h-full w-full bg-black"
                  />
                </div>

                {/* Info */}
                <div className="min-w-0 flex-grow">
                  <h3 className="truncate text-sm font-bold transition-colors group-hover:text-[var(--accent-cyan)] md:text-base">
                    {fk.title}
                  </h3>
                  <div className="mono mt-1 flex items-center gap-2 truncate text-[9px] text-white/40 md:text-[10px]">
                    <GitFork className="h-3 w-3" />
                    <span>Fork of {ragId.slice(0, 8)}…</span>
                    <span className="hidden md:inline">•</span>
                    <span className="hidden truncate text-[var(--accent-cyan)] md:inline">{fk.category}</span>
                  </div>
                </div>

                {/* Right: Likes + Status */}
                <div className="flex flex-col items-end gap-2">
                  {/* Like button */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation(); // prevent card navigation
                      handleToggleLike(fk.id);
                    }}
                    disabled={likeState.loading}
                    title={profile?.id ? (likeState.liked ? t("tabs.forks.removeLike") : t("tabs.forks.giveLike")) : t("tabs.forks.loginToLike")}
                    className={`mono flex items-center gap-1 rounded-full border px-2 py-1 text-xs font-bold transition-all hover:scale-105 active:scale-95 disabled:opacity-40 md:gap-2 md:px-3 ${
                      likeState.liked
                        ? "border-[var(--accent-red)] bg-[var(--accent-red)]/15 text-[var(--accent-red)]"
                        : "border-white/20 bg-white/5 text-white/50 group-hover:border-[var(--accent-red)]/50 group-hover:text-[var(--accent-red)]/70"
                    }`}
                  >
                    <Heart
                      className={`h-3 w-3 transition-all ${likeState.liked ? "fill-current" : ""}`}
                    />
                    <span>{likeState.likes}</span>
                  </button>

                  {/* Status badge */}
                  <span
                    className="flex items-center gap-1 text-[8px] font-bold uppercase tracking-widest md:text-[9px]"
                    style={{ color: cfg.color }}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: cfg.color, boxShadow: `0 0 5px ${cfg.color}` }}
                    />
                    {cfg.label}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
