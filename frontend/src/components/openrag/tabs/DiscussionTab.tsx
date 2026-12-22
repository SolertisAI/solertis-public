"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Search, SlidersHorizontal, ChevronUp, ChevronDown, Flame, CheckCircle, Pin, MessageCircle, Plus } from "lucide-react";
import { buildAvatarUrl } from "@/data/profile";
import { discussionService } from "@/services/discussionService";
import type { ApiDiscussion } from "@/types/api";
import { DiscussionDetail } from "./DiscussionDetail";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { useDiscussionList } from "@/hooks/useDiscussionList";
import { useLanguage } from "@/context/LanguageContext";

const STATUS_CONFIG: Record<
  ApiDiscussion["status"],
  { label: string; color: string; icon: typeof Flame }
> = {
  hot: { label: "Hot", color: "var(--accent-red)", icon: Flame },
  solved: { label: "Solved", color: "var(--accent-green)", icon: CheckCircle },
  pinned: { label: "Pinned", color: "var(--accent-cyan)", icon: Pin },
  active: { label: "Active", color: "#9ca3af", icon: MessageCircle },
};

export function DiscussionTab({ ragId }: { ragId: string }) {
  const { t } = useLanguage();
  const { profile } = useAuth();
  const { requireAuth } = useGuestGuard();
  const queryClient = useQueryClient();
  const currentUserId = profile?.id;
  const { data: discussions = [], isLoading: loading } = useDiscussionList(ragId);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "yours" | "participated" | "unanswered">("all");
  // Sort direction: newest | hottest
  const [sortBy, setSortBy] = useState<"newest" | "hottest">("newest");
  
  const [selectedDiscussionId, setSelectedDiscussionId] = useState<string | null>(null);
  
  // New discussion form
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newTags, setNewTags] = useState("");
  const [creating, setCreating] = useState(false);

  const handleCreateDiscussion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireAuth("guest.reason.newTopic")) return;
    if (!newTitle.trim()) return;
    
    setCreating(true);
    try {
      const tagsArray = newTags.split(",").map(t => t.trim()).filter(Boolean);
      const newDisc = await discussionService.createDiscussion(ragId, newTitle, newDescription, tagsArray.length > 0 ? tagsArray : ["General"]);
      queryClient.invalidateQueries({ queryKey: ["rag", ragId, "discussions"] });
      setShowNewForm(false);
      setNewTitle("");
      setNewDescription("");
      setNewTags("");
      setSelectedDiscussionId(newDisc.id);
    } catch (err) {
      console.error(err);
    } finally {
      setCreating(false);
    }
  };

  if (selectedDiscussionId) {
    return (
      <DiscussionDetail 
        discussionId={selectedDiscussionId} 
        onBack={() => setSelectedDiscussionId(null)} 
      />
    );
  }

  // ─── Filter + sort pipeline ────────────────────────────────────────────────
  const filtered = discussions
    .filter((th) => {
      // Text search
      if (search && !th.title.toLowerCase().includes(search.toLowerCase())) return false;

      // Tab filter
      if (filter === "yours") {
        // Show only discussions opened by the current user (requiere sesión).
        return Boolean(currentUserId) && th.users?.id === currentUserId;
      }
      if (filter === "participated") {
        // Show discussions with replies (user likely participated).
        // A backend-side `has_participated` flag would be more accurate;
        // this is the best client-side approximation without extra round-trips.
        return th.replies_count > 0;
      }
      if (filter === "unanswered") {
        return th.replies_count === 0;
      }
      return true; // "all"
    })
    .sort((a, b) => {
      if (sortBy === "hottest") return (b.votes ?? 0) - (a.votes ?? 0);
      // newest (default) — descending by created_at
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

  return (
    <div className="pb-20">
      <div className="flex items-center justify-between mb-6">
        <h2 className="pixel-clean text-2xl uppercase tracking-wider">
          Active Discussions
        </h2>
        <button 
          onClick={() => {
            if (!requireAuth("guest.reason.newTopic")) return;
            setShowNewForm(!showNewForm);
          }}
          className="flex items-center gap-2 bg-[var(--accent-cyan)]/10 hover:bg-[var(--accent-cyan)]/20 border border-[var(--accent-cyan)]/50 text-[var(--accent-cyan)] px-3 py-1.5 text-xs font-bold uppercase tracking-widest transition-colors"
        >
          <Plus className="w-4 h-4" /> New Topic
        </button>
      </div>
      
      {showNewForm && (
        <form onSubmit={handleCreateDiscussion} className="bg-[#111114] border border-[var(--accent-cyan)]/30 p-4 mb-6 flex flex-col gap-3 rounded-sm">
          <input 
            type="text"
            placeholder="Discussion Title"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            className="bg-black/50 border border-white/10 p-2 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent-cyan)]"
            required
          />
          <textarea 
            placeholder="Describe your issue or topic..."
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            className="bg-black/50 border border-white/10 p-2 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent-cyan)] min-h-[100px]"
            required
          />
          <input 
            type="text"
            placeholder="Tags (comma separated, e.g. bug, help, idea)"
            value={newTags}
            onChange={(e) => setNewTags(e.target.value)}
            className="bg-black/50 border border-white/10 p-2 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent-cyan)]"
          />
          <div className="flex justify-end gap-2 mt-2">
            <button 
              type="button" 
              onClick={() => setShowNewForm(false)}
              className="text-white/50 hover:text-white px-3 py-1.5 text-xs font-bold uppercase tracking-widest"
            >
              Cancel
            </button>
            <button 
              type="submit"
              disabled={creating}
              className="bg-[var(--accent-cyan)] text-black px-4 py-1.5 text-xs font-bold uppercase tracking-widest disabled:opacity-50"
            >
              {creating ? "Creating..." : "Create"}
            </button>
          </div>
        </form>
      )}

      {/* Search */}
      <div className="mb-6 flex items-center border border-white/10 bg-black/50 px-4 py-3 transition-colors focus-within:border-[var(--accent-cyan)]">
        <Search className="mr-3 h-5 w-5 text-white/40" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("tabs.discussion.searchPlaceholder")}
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
              ["all", "All Topics"],
              ["yours", "Your Topics"],
              ["participated", "Participated"],
              ["unanswered", "Unanswered"],
            ] as const
          ).map(([key, label]) => (
            <span
              key={key}
              onClick={() => setFilter(key)}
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
          onClick={() => setSortBy(s => s === "newest" ? "hottest" : "newest")}
          className="flex cursor-pointer items-center gap-1 whitespace-nowrap text-[10px] font-bold uppercase tracking-widest text-white/60 hover:text-white md:text-xs"
        >
          {sortBy === "hottest" ? "Hottest" : "Newest"}
          {sortBy === "hottest" ? <ChevronDown className="h-4 w-4" /> : <ChevronDown className="h-4 w-4 rotate-180" />}
        </div>
      </div>

      {/* Thread list */}
      {loading ? (
        <div className="text-center text-white/40 py-8 mono">Loading discussions...</div>
      ) : filtered.length === 0 ? (
        <div className="text-center text-white/40 py-8 mono">No discussions found.</div>
      ) : (
        <div className="flex flex-col gap-3">
          {filtered.map((th) => {
            const cfg = STATUS_CONFIG[th.status] || STATUS_CONFIG.active;
            const Icon = cfg.icon;
            return (
              <div
                key={th.id}
                onClick={() => setSelectedDiscussionId(th.id)}
                className="group flex cursor-pointer items-center gap-4 border border-white/5 bg-[#111114] p-4 transition-all hover:border-[var(--accent-cyan)] hover:bg-[#16161b] rounded-sm"
              >
                <div
                  className="h-10 w-10 flex-shrink-0 overflow-hidden rounded-full border md:h-12 md:w-12 bg-black"
                  style={{ borderColor: `${cfg.color}50` }}
                >
                  <img
                    src={buildAvatarUrl((th.users?.avatar_style || "avataaars") as any, th.users?.avatar_seed || th.users?.username || "default", "000000", th.users?.avatar_url)}
                    alt="User Avatar"
                    className="h-full w-full"
                  />
                </div>
                <div className="min-w-0 flex-grow">
                  <h3 className="truncate text-sm font-bold transition-colors group-hover:text-[var(--accent-cyan)] md:text-base">
                    {th.title}
                  </h3>
                  <div className="mono mt-1 flex items-center gap-2 truncate text-[9px] text-white/40 md:text-[10px]">
                    <span>{new Date(th.created_at).toLocaleDateString()}</span>
                    <span>•</span>
                    <span className="text-white/70 group-hover:underline">{th.replies_count} replies</span>
                    <span className="hidden md:inline">•</span>
                    {th.tags && th.tags.length > 0 && (
                      <span className="hidden truncate text-[var(--accent-cyan)] md:inline">{th.tags[0]}</span>
                    )}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <div className="flex items-center gap-1 rounded-full border border-white/20 bg-white/5 px-2 py-1 transition-colors group-hover:border-[var(--accent-cyan)] group-hover:text-[var(--accent-cyan)] md:gap-2 md:px-3">
                    <ChevronUp className="h-3 w-3 md:h-4 md:w-4" />
                    <span className="text-xs font-bold md:text-sm">{th.votes}</span>
                  </div>
                  <span
                    className="flex items-center gap-1 text-[8px] font-bold uppercase tracking-widest md:text-[9px]"
                    style={{ color: cfg.color }}
                  >
                    <Icon className="h-3 w-3" /> {cfg.label}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
