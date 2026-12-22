"use client";

import React from "react";
import { Star, GitFork, Cpu, Clock } from "lucide-react";
import { motion } from "framer-motion";
import type { RagNetwork } from "@/data/rags";
import { formatCount } from "@/lib/format";
import { RagStatusDot } from "./RagCard/RagStatusDot";
import { RagTags } from "./RagCard/RagTags";
import { RagOwnerBadge } from "./RagCard/RagOwnerBadge";
import { RagStars } from "./RagCard/RagStars";
import { RagCategoryIcon } from "./RagCard/RagCategoryIcon";
import { McpVoteBadge } from "@/components/openrag/continuous-learning/McpVoteBadge";

type RagCardVariant = "grid" | "list" | "compact" | "detail";

interface RagCardProps {
  rag: any;
  variant?: RagCardVariant;
  onClick?: (rag: any) => void;
  animated?: boolean;
  animatedIndex?: number;
  showActions?: boolean;
}

function getMetricColor(value: number | null): string {
  if (value === null) return "text-white/40";
  const decimalValue = value > 1 ? value / 100 : value;
  if (decimalValue >= 0.9) return "text-emerald-400";
  if (decimalValue >= 0.8) return "text-amber-400";
  return "text-rose-400";
}

function formatMetric(value: number | null): string {
  if (value === null) return "N/A";
  const percentage = value > 1 ? value : value * 100;
  return `${percentage.toFixed(1)}%`;
}

export const RagCard = React.memo(function RagCard({
  rag,
  variant = "grid",
  onClick,
  animated = false,
  animatedIndex = 0,
  showActions = false,
}: RagCardProps) {
  const accent = "var(--accent-cyan)";
  const endDateStr = rag.campaignEndDate || rag.activeCampaign?.end_date;
  const formattedCardEndDate = (() => {
    let dStr = endDateStr;
    if (!dStr && rag.isCompetition) {
      const base = rag.activeCampaign?.start_date || rag.campaignStartDate;
      const d = base ? new Date(base) : new Date();
      d.setDate(d.getDate() + 30);
      dStr = d.toISOString();
    }
    if (!dStr) return null;
    const d = new Date(dStr);
    if (isNaN(d.getTime())) return null;
    return d.toLocaleDateString("es-AR", { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  })();

  const card = (
    <button
      type="button"
      onClick={onClick ? () => onClick(rag) : undefined}
      className={`group text-left ${onClick ? "cursor-pointer" : ""} ${
        variant === "grid"
          ? "content-card relative"
          : variant === "list"
          ? "card-hover flex w-full items-center gap-4 border border-white/8 bg-[#111114] p-4"
          : variant === "detail"
          ? "w-full"
          : "flex items-center gap-4 border border-white/5 bg-[#111114] p-4 transition-all hover:border-[var(--accent-cyan)] rounded-sm"
      }`}
    >
      {rag.nodeType === "mcp" ? (
        <>
          <div className="relative flex h-32 items-center justify-center overflow-hidden bg-gradient-to-br from-cyan-950/40 via-black to-slate-950 border-b border-cyan-500/20">
            <span className="absolute left-2 top-2 mono border border-cyan-500/40 bg-cyan-950/80 px-2 py-0.5 text-[8px] font-bold uppercase tracking-wider text-cyan-300 rounded">
              MCP Node
            </span>
            <span className="absolute right-2 top-2 mono border border-emerald-500/30 bg-emerald-950/80 px-2 py-0.5 text-[8px] font-bold text-emerald-400 rounded">
              {rag.price_per_call_cents > 0 ? `$${(rag.price_per_call_cents / 100).toFixed(2)} / call` : 'Gratis'}
            </span>
            <div className="transition-transform group-hover:scale-110 text-cyan-400">
              <Cpu className="h-10 w-10" />
            </div>
          </div>
          <div className="flex flex-grow flex-col p-4">
            <h3 className="truncate text-sm font-bold text-white group-hover:text-cyan-400">
              {rag.title}
            </h3>
            <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-white/50 font-mono">
              {rag.tool_description || rag.shortDescription || rag.description}
            </p>
            <div className="mt-3">
              <RagTags tags={rag.tags || [rag.tool_name]} />
            </div>
            <div className="mt-2">
              <McpVoteBadge summary={rag.votes ?? null} />
            </div>
            <div className="mt-auto flex items-end justify-between border-t border-white/5 pt-3">
              <div className="flex flex-col">
                <span className="mono text-[9px] font-bold text-cyan-300">@{rag.creator_username || rag.owner}</span>
                <span className="mono text-[8px] uppercase tracking-wider text-white/30 truncate max-w-[120px]">
                  {rag.tool_name}
                </span>
              </div>
              <span className="mono text-[9px] text-white/40 border border-white/10 px-1.5 py-0.5 rounded">
                API Gateway
              </span>
            </div>
          </div>
        </>
      ) : variant === "grid" ? (
        <>
          {/* Image area */}
          <div
            className="relative flex h-32 items-center justify-center overflow-hidden"
            style={{ background: `linear-gradient(135deg, ${accent}18, transparent 70%)` }}
          >
            <div
              className="absolute inset-0 opacity-20"
              style={{
                backgroundImage: `linear-gradient(${accent}15 1px, transparent 1px), linear-gradient(90deg, ${accent}15 1px, transparent 1px)`,
                backgroundSize: "20px 20px",
              }}
            />
            {rag.isCompetition && (
              <span className="absolute right-2 top-2 flex items-center gap-1 border border-[var(--accent-red)] bg-[var(--accent-red)] px-1.5 py-0.5 text-[7px] font-black uppercase tracking-wider text-black">
                <span className="h-1 w-1 rounded-full bg-black" /> LIVE
              </span>
            )}
            {rag.featured && !rag.isCompetition && (
              <span className="absolute right-2 top-2 border border-[var(--accent-cyan)]/40 bg-black/60 px-1.5 py-0.5 text-[7px] font-bold uppercase tracking-wider text-[var(--accent-cyan)]">
                Featured
              </span>
            )}
            <span className="absolute left-2 top-2">
              <RagStatusDot status={rag.status} />
            </span>
            <div
              className="transition-transform group-hover:scale-110"
              style={{ color: accent }}
            >
              <RagCategoryIcon category={rag.category} />
            </div>
            {rag.competitionPrize && (
              <div className="absolute bottom-2 right-2 flex flex-col items-end gap-1 pointer-events-none">
                <span className="mono border border-[var(--accent-amber)]/40 bg-black/80 px-2 py-0.5 text-[9px] font-bold text-[var(--accent-amber)] rounded-xs shadow-sm">
                  PRIZE: {rag.competitionPrize}
                </span>
                {formattedCardEndDate && (
                  <span className="mono border border-[var(--accent-cyan)]/40 bg-black/90 px-1.5 py-0.5 text-[8px] font-bold text-[var(--accent-cyan)] flex items-center gap-1 rounded-xs shadow-sm">
                    <Clock className="h-2.5 w-2.5 text-[var(--accent-cyan)] shrink-0" />
                    FIN: {formattedCardEndDate}
                  </span>
                )}
              </div>
            )}
          </div>
          {/* Body */}
          <div className="flex flex-grow flex-col p-4">
            <h3 className="truncate text-sm font-bold text-white group-hover:text-[var(--accent-cyan)]">
              {rag.title}
            </h3>
            <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-white/50">
              {rag.shortDescription}
            </p>
            <div className="mt-3">
              <RagTags tags={rag.tags} />
            </div>
            <div className="mt-auto flex items-end justify-between border-t border-white/5 pt-3">
              <div className="flex flex-col">
                <RagOwnerBadge owner={rag.owner} ownerAvatarStyle={rag.ownerAvatarStyle} ownerAvatarSeed={rag.ownerAvatarSeed || rag.owner} ownerAvatarUrl={rag.ownerAvatarUrl} />
                <span className="mono text-[8px] uppercase tracking-wider text-white/30">
                  {rag.updatedAgo} · {rag.dbEngine}
                </span>
              </div>
              <RagStars stars={rag.stars} forks={rag.forks} accent={accent} />
            </div>
          </div>
        </>
      ) : variant === "list" ? (
        <>
          <div
            className="flex h-14 w-14 flex-shrink-0 items-center justify-center border"
            style={{
              borderColor: `${accent}40`,
              background: `linear-gradient(135deg, ${accent}15, transparent)`,
            }}
          >
            <div style={{ color: accent }}>
              <RagCategoryIcon category={rag.category} size="sm" />
            </div>
          </div>
          <div className="min-w-0 flex-grow">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-sm font-bold text-white group-hover:text-[var(--accent-cyan)]">
                {rag.title}
              </h3>
              {rag.isCompetition && (
                <span className="flex items-center gap-1 border border-[var(--accent-red)]/40 bg-[var(--accent-red)]/10 px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wider text-[var(--accent-red)]">
                  <span className="h-1 w-1 rounded-full bg-[var(--accent-red)]" /> LIVE
                </span>
              )}
            </div>
            <p className="mt-1 line-clamp-1 text-[11px] text-white/50">{rag.shortDescription}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 mono text-[8px] uppercase tracking-widest text-white/40">
              <span className="text-[var(--accent-cyan)]">@{rag.owner}</span>
              <span>·</span>
              <span>{rag.dbEngine}</span>
              <span>·</span>
              <span>{rag.dimensions}d</span>
              <span>·</span>
              <span>{rag.entities} entities</span>
              <span>·</span>
              <span>{rag.updatedAgo}</span>
            </div>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-1 border border-white/15 px-2 py-1 text-[var(--accent-cyan)]">
              <Star className="h-3 w-3 fill-[var(--accent-cyan)]" />
              <span className="mono text-xs font-bold">{formatCount(rag.stars)}</span>
            </div>
            <RagStatusDot status={rag.status} />
          </div>
        </>
      ) : variant === "detail" ? (
        <div>
          <h1 className="pixel-clean text-3xl font-bold text-white">{rag.title}</h1>
          <p className="mt-2 text-sm text-white/60">{rag.shortDescription}</p>
          <div className="mt-3 flex items-center gap-3">
            <RagStatusDot status={rag.status} size="md" />
            <RagStars stars={rag.stars} forks={rag.forks} accent={accent} />
          </div>
          <div className="mt-3">
            <RagTags tags={rag.tags} limit={6} />
          </div>
        </div>
      ) : variant === "compact" ? (
        <>
          <div
            className="flex h-12 w-12 flex-shrink-0 items-center justify-center border"
            style={{
              borderColor: `${accent}40`,
              background: `linear-gradient(135deg, ${accent}15, transparent)`,
            }}
          >
            <div style={{ color: accent }}>
              <RagCategoryIcon category={rag.category} size="sm" />
            </div>
          </div>
          <div className="min-w-0 flex-grow">
            <h3 className="truncate text-sm font-bold text-white group-hover:text-[var(--accent-cyan)]">
              {rag.title}
            </h3>
            <p className="mt-1 line-clamp-1 text-[10px] text-white/50">{rag.shortDescription}</p>
            <div className="mt-1 flex items-center gap-2">
              <span className="mono text-[8px] uppercase tracking-widest text-white/40">@{rag.owner}</span>
              <RagStatusDot status={rag.status} />
            </div>
          </div>
          <div className="flex-shrink-0 text-right">
            <RagStars stars={rag.stars} accent={accent} />
            <div className="mt-1 mono text-[8px] text-white/40">{rag.updatedAgo}</div>
          </div>
        </>
      ) : null}
    </button>
  );

  if (animated) {
    return (
      <motion.div
        className="h-full flex flex-col"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, delay: animatedIndex * 0.05, ease: "easeOut" }}
        whileHover={{ y: -4, transition: { duration: 0.2 } }}
        whileTap={{ scale: 0.98 }}
      >
        {card}
      </motion.div>
    );
  }

  return card;
});
