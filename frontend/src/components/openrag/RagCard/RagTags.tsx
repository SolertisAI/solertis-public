"use client";

export function RagTags({ tags, limit = 3 }: { tags: string[]; limit?: number }) {
  return (
    <div className="flex flex-wrap gap-1">
      {tags.slice(0, limit).map((tag) => (
        <span
          key={tag}
          className="mono border border-white/8 bg-black/40 px-1.5 py-0.5 text-[7px] uppercase tracking-wider text-white/50"
        >
          {tag}
        </span>
      ))}
    </div>
  );
}
