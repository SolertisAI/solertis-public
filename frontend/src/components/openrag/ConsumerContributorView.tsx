"use client";

import { useState, useMemo, useEffect } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Search, MessageSquare, X, Flame, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { BrandSlider } from "@/components/openrag/BrandSlider";
import { RagCard } from "@/components/openrag/RagCard";
import { HorizontalScroll } from "@/components/openrag/HorizontalScroll";
import { EvaluationForm } from "@/components/openrag/evaluation-form";
import { useLanguage } from "@/context/LanguageContext";
import type { RagNetwork, WorkspaceMode } from "@/data/rags";
import type { McpVoteSummary } from "@/types/api";

const ChatView = dynamic(() => import("@/components/openrag/chat-view").then(m => m.ChatView), {
 loading: () => <div className="flex items-center justify-center p-8"><div className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" /></div>,
});

export type AppView = "grid" | "chat" | "form";

export type McpConsumerNode = {
  id: string;
  nodeType: "mcp";
  title: string;
  tool_name: string;
  tool_description: string;
  shortDescription?: string;
  description?: string;
  price_per_call_cents: number;
  creator_username: string;
  owner?: string;
  tags?: string[];
  category?: string;
  votes?: McpVoteSummary | null;
  stars?: number;
  forks?: number;
  isCompetition?: boolean;
  rewardPoolCents?: number;
  competitionPrize?: string;
};

export type ConsumerNode = (RagNetwork & { nodeType?: "rag" }) | McpConsumerNode;

interface ConsumerContributorViewProps {
 workspaceMode: WorkspaceMode; // "consumidor" or "contribuidor"
 rags: ConsumerNode[];
 searchQuery: string;
 setSearchQuery: (val: string) => void;
 onStarToggle?: (ragId: string, starred: boolean, newStars: number) => void;
}

export function ConsumerContributorView({ workspaceMode, rags, searchQuery, setSearchQuery, onStarToggle }: ConsumerContributorViewProps) {
  const { t } = useLanguage();
  const router = useRouter();
  const [view, setView] = useState<AppView>("grid");
  const [selectedNode, setSelectedNode] = useState<RagNetwork | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);

 // Reset internal state when workspaceMode changes — prevents staying on chat/form
 // view after switching from consumer to contributor (or vice versa)
 useEffect(() => {
 setView("grid");
 setSelectedNode(null);
 setSelectedCategory(null);
 }, [workspaceMode]);

 const categories = useMemo(
 () =>
  Array.from(
  new Set(
   rags.map((n) => n.category).filter(Boolean) as string[]
  )
  ),
 [rags]
 );

 const filteredNodes = useMemo(() => {
 let nodes = rags;

 // The rags are already filtered by text search in page.tsx if passed as filteredRags
 // But we still apply category filtering here
 if (selectedCategory) {
  nodes = nodes.filter((n) => n.category === selectedCategory);
 }

 return nodes;
 }, [rags, searchQuery, selectedCategory]);

 const isFiltering = useMemo(() => {
 return searchQuery.trim().length > 0 || selectedCategory !== null;
 }, [searchQuery, selectedCategory]);

  const competitions = useMemo(() => {
  const parsePrize = (prize: string | undefined): number => {
    if (!prize) return 0;
    const raw = prize.replace(/[$,]/g, "").trim();
    const num = parseFloat(raw);
    if (!isNaN(num)) {
      if (/[kK]$/.test(raw)) return num * 1000;
      if (/[mM]$/.test(raw)) return num * 1000000;
      return num;
    }
    return 0;
  };
  return filteredNodes
   .filter((n) => n.isCompetition && ((n.rewardPoolCents ?? 0) > 0 || n.competitionPrize))
   .sort((a, b) => {
   const prizeA = a.rewardPoolCents || parsePrize(a.competitionPrize) * 100;
   const prizeB = b.rewardPoolCents || parsePrize(b.competitionPrize) * 100;
   if (prizeB !== prizeA) {
    return prizeB - prizeA;
   }
   return (b.stars || 0) - (a.stars || 0);
   })
   .slice(0, 5);
  }, [filteredNodes]);

  const trending = useMemo(() => {
  return filteredNodes
   .sort((a, b) => {
   if ((b.stars || 0) !== (a.stars || 0)) {
    return (b.stars || 0) - (a.stars || 0);
   }
   return (b.forks || 0) - (a.forks || 0);
   })
   .slice(0, 5);
  }, [filteredNodes]);

 /* ── Navigation handlers ── */
 const handleNodeClick = (node: ConsumerNode) => {
  if (node.nodeType === "mcp") {
    router.push(`/mcp/${node.id}`);
    return;
  }
  setSelectedNode(node);
  setView(workspaceMode === "contribuidor" ? "form" : "chat");
 };

 const handleBack = () => {
 setView("grid");
 setSelectedNode(null);
 };

 return (
 <div className="flex-1 flex flex-col min-h-0 bg-background role-non-technical">
  <BrandSlider />
  {/* ───── Main Content ───── */}
  <main className="flex-1 flex flex-col min-h-0 relative">
  <AnimatePresence mode="wait">
   {/* ── GRID VIEW ── */}
   {view === "grid" && (
   <motion.div
    key="grid"
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    transition={{ duration: 0.2 }}
    className="flex-1 flex flex-col overflow-y-auto"
   >
    {/* Hero */}
    <section className="w-full px-4 md:px-12 lg:px-16 xl:px-20 pt-4 sm:pt-6 pb-2">
    <motion.h1
     initial={{ opacity: 0, y: 12 }}
     animate={{ opacity: 1, y: 0 }}
     transition={{ delay: 0.05 }}
     className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground"
    >
      {workspaceMode === "contribuidor"
      ? t("dashboard.hero.evalTitle")
      : t("dashboard.hero.exploreTitle")}
    </motion.h1>
    <motion.p
     initial={{ opacity: 0, y: 12 }}
     animate={{ opacity: 1, y: 0 }}
     transition={{ delay: 0.1 }}
     className="mt-2 text-sm sm:text-base text-muted-foreground max-w-xl"
    >
      {workspaceMode === "contribuidor"
      ? t("dashboard.hero.evalSubtitle")
      : t("dashboard.hero.exploreSubtitle")}
    </motion.p>

    {/* Category pills */}
    <motion.div
     initial={{ opacity: 0, y: 8 }}
     animate={{ opacity: 1, y: 0 }}
     transition={{ delay: 0.15 }}
     className="flex flex-wrap gap-2 mt-5"
    >
     <button
     onClick={() => setSelectedCategory(null)}
     className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
      selectedCategory === null
      ? "bg-primary text-primary-foreground shadow-sm"
      : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
     }`}
     >
      {t("dashboard.filter.all")}
     </button>
     {categories.map((cat) => (
     <button
      key={cat}
      onClick={() =>
      setSelectedCategory(
       selectedCategory === cat ? null : cat
      )
      }
      className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
      selectedCategory === cat
       ? "bg-primary text-primary-foreground shadow-sm"
       : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
      }`}
     >
      {cat}
     </button>
     ))}
    </motion.div>
    </section>

    {/* Cards Grid / Sections */}
    <section className="flex-1 w-full px-4 md:px-12 lg:px-16 xl:px-20 py-6 pb-20">
    {isFiltering ? (
     // Flat search results
     <div>
     <div className="mb-6 flex items-center gap-3 border-b border-white/5 pb-3">
      <Search className="h-5 w-5 text-primary" />
       <h2 className="text-lg font-bold text-foreground">
       {t("dashboard.search.results")}
       </h2>
      <span className="border border-white/10 bg-black/40 px-2.5 py-0.5 text-xs text-muted-foreground rounded font-medium">
      {filteredNodes.length}
      </span>
     </div>

     {filteredNodes.length > 0 ? (
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
      {filteredNodes.map((node, i) => (
                          <RagCard
                            key={node.id}
                            rag={node}
                            animated
                            animatedIndex={i}
                            onClick={handleNodeClick}
                          />
                        ))}
      </div>
     ) : (
      <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="flex flex-col items-center justify-center py-20 text-center"
      >
      <div className="h-14 w-14 rounded-2xl bg-muted flex items-center justify-center mb-4">
       <MessageSquare className="h-6 w-6 text-muted-foreground" />
      </div>
       <h3 className="font-semibold text-sm text-foreground">
        {t("dashboard.search.noResults")}
       </h3>
       <p className="text-xs text-muted-foreground mt-1 max-w-xs">
        {t("dashboard.search.noResultsHint")}
       </p>
       {searchQuery && (
        <button
        onClick={() => setSearchQuery("")}
        className="mt-4 text-xs font-semibold text-primary hover:underline"
        >
        {t("dashboard.search.clearSearch")}
        </button>
       )}
      </motion.div>
     )}
     </div>
    ) : (
     // Divided sections (Default dashboard)
     <div className="flex flex-col gap-12">
     {/* Competitions Section */}
     {competitions.length > 0 && (
      <div>
      <div className="mb-6 flex items-end justify-between border-b border-white/5 pb-3">
       <div className="flex items-center gap-3">
       <Sparkles className="h-5 w-5 text-amber-500 animate-pulse" />
       <h2 className="text-lg font-bold text-amber-500 tracking-tight">
         {t("dashboard.sections.competitions")}
        </h2>
        <span className="border border-amber-500/20 bg-amber-500/5 px-2.5 py-0.5 text-xs text-amber-500 rounded font-bold">
         {competitions.length}
        </span>
        </div>
        <p className="hidden text-xs text-muted-foreground md:block font-medium">
        {t("dashboard.sections.competitionsSub")}
        </p>
      </div>
        <HorizontalScroll>
         {competitions.map((node, i) => (
           <div key={node.id} className="flex-[0_0_300px] min-w-0 flex flex-col">
             <RagCard
               rag={node}
               animated
               animatedIndex={i}
               onClick={handleNodeClick}
             />
           </div>
         ))}
        </HorizontalScroll>
        </div>
       )}

       {/* Trending Nodes Section */}
       {trending.length > 0 && (
        <div>
        <div className="mb-6 flex items-end justify-between border-b border-white/5 pb-3">
         <div className="flex items-center gap-3">
         <Flame className="h-5 w-5 text-emerald-500" />
         <h2 className="text-lg font-bold text-emerald-500 tracking-tight">
           {t("dashboard.sections.trending")}
          </h2>
          <span className="border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-0.5 text-xs text-emerald-500 rounded font-bold">
           {trending.length}
          </span>
          </div>
          <p className="hidden text-xs text-muted-foreground md:block font-medium">
          {t("dashboard.sections.trendingSub")}
         </p>
        </div>
        <HorizontalScroll>
         {trending.map((node, i) => (
           <div key={node.id} className="flex-[0_0_300px] min-w-0 flex flex-col">
            <RagCard
              rag={node}
              animated
              animatedIndex={i}
              onClick={handleNodeClick}
            />
          </div>
        ))}
       </HorizontalScroll>
      </div>
     )}

     {filteredNodes.length === 0 && (
      <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="flex flex-col items-center justify-center py-20 text-center"
      >
      <div className="h-14 w-14 rounded-2xl bg-muted flex items-center justify-center mb-4">
       <MessageSquare className="h-6 w-6 text-muted-foreground" />
      </div>
       <h3 className="font-semibold text-sm text-foreground">
        {t("dashboard.search.noResults")}
       </h3>
       <p className="text-xs text-muted-foreground mt-1 max-w-xs">
        {t("dashboard.search.noResultsHint")}
       </p>
      </motion.div>
     )}
     </div>
    )}
    </section>
   </motion.div>
   )}

   {/* ── CHAT VIEW (consumer) ── */}
   {view === "chat" && selectedNode && (
   <motion.div
    key="chat"
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    transition={{ duration: 0.2 }}
    className="absolute inset-0 flex flex-col bg-background z-20"
   >
    <ChatView node={selectedNode} onBack={handleBack} onStarToggle={onStarToggle} />
   </motion.div>
   )}

   {/* ── FORM VIEW (contributor) ── */}
   {view === "form" && selectedNode && (
   <motion.div
    key="form"
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    transition={{ duration: 0.2 }}
    className="absolute inset-0 flex flex-col bg-background z-20"
   >
    <EvaluationForm node={selectedNode} onBack={handleBack} onStarToggle={onStarToggle} />
   </motion.div>
   )}
  </AnimatePresence>
  </main>
 </div>
 );
}
