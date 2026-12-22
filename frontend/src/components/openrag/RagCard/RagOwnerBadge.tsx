"use client";

import { buildAvatarUrl } from "@/data/profile";

export function RagOwnerBadge({ owner, ownerAvatarStyle, ownerAvatarSeed, ownerAvatarUrl }: { owner: string; ownerAvatarStyle?: string; ownerAvatarSeed?: string; ownerAvatarUrl?: string | null }) {
  return (
    <div className="flex items-center gap-2">
      <img
        src={buildAvatarUrl(
          (ownerAvatarStyle as any) || "avataaars",
          ownerAvatarSeed || owner || "default",
          "000000",
          ownerAvatarUrl,
        )}
        alt={owner}
        className="h-6 w-6 rounded-full border border-white/10 bg-black object-cover"
      />
      <span className="mono text-[8px] uppercase tracking-wider text-white/40">By: {owner}</span>
    </div>
  );
}
