import type { LucideIcon } from "lucide-react";

export function ConfigRow({ icon: Icon, label, value, highlight }: { icon: LucideIcon; label: string; value: string; highlight?: boolean }) {
  return (
    <div className="flex items-center justify-between border border-white/5 bg-black px-4 py-3 mono text-xs shadow-inner">
      <span className="flex items-center gap-2 uppercase tracking-widest text-white/50">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </span>
      <span
        className={
          highlight
            ? "border border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 px-2 py-0.5 font-bold text-[var(--accent-cyan)]"
            : "font-bold text-[var(--accent-green)]"
        }
      >
        {value}
      </span>
    </div>
  );
}
