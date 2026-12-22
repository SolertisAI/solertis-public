"use client";

import { Star, GitFork } from "lucide-react";
import { formatCount } from "@/lib/format";

export function RagStars({ stars, forks, accent }: { stars: number; forks?: number; accent: string }) {
  return (
    <div className="flex items-center gap-2">
      {forks !== undefined && (
        <div className="flex items-center gap-1 mono text-[9px] text-white/40">
          <GitFork className="h-3 w-3" />
          {forks}
        </div>
      )}
      <div className="flex items-center gap-1 text-[11px] font-bold" style={{ color: accent }}>
        <Star className="h-3 w-3 fill-current" />
        {formatCount(stars)}
      </div>
    </div>
  );
}
