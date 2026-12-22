"use client";

import React from "react";
import { Sparkles, Flame, Crown } from "lucide-react";
import type { RagNetwork } from "@/data/rags";
import { RagCard } from "./RagCard";
import { HorizontalScroll } from "./HorizontalScroll";

interface RagSectionProps {
  title: string;
  subtitle?: string;
  icon: "owned" | "trending" | "competition";
  rags: RagNetwork[];
  onSelect: (rag: RagNetwork) => void;
}

const ICONS = {
  owned: Crown,
  trending: Flame,
  competition: Sparkles,
};

const ACCENTS = {
  owned: "var(--accent-cyan)",
  trending: "var(--accent-green)",
  competition: "var(--accent-red)",
};

export const RagSection = React.memo(function RagSection({
  title,
  subtitle,
  icon,
  rags,
  onSelect,
}: RagSectionProps) {
  if (rags.length === 0) return null;
  const Icon = ICONS[icon];
  const accent = ACCENTS[icon];

  return (
    <section className="mb-12">
      {/* Section header */}
      <div className="mb-5 flex items-end justify-between border-b border-white/5 pb-3">
        <div className="flex items-center gap-3">
          <Icon className="h-5 w-5" style={{ color: accent }} />
          <h2
            className="pixel-clean text-lg uppercase tracking-wider md:text-xl"
            style={{ color: accent }}
          >
            {title}
          </h2>
          <span
            className="mono border px-2 py-0.5 text-[9px] uppercase tracking-widest"
            style={{
              color: accent,
              borderColor: `${accent}30`,
              background: `${accent}10`,
            }}
          >
            {rags.length}
          </span>
        </div>
        {subtitle && (
          <p className="mono hidden text-[9px] uppercase tracking-widest text-white/30 md:block">
            {subtitle}
          </p>
        )}
      </div>

      {/* Horizontal scroll row (Netflix style) */}
      <HorizontalScroll>
        {rags.map((rag) => (
          <div key={rag.id} className="flex-[0_0_300px] min-w-0 flex flex-col">
            <RagCard
              rag={rag}
              onClick={onSelect}
              variant="grid"
            />
          </div>
        ))}
      </HorizontalScroll>
    </section>
  );
});
