import type { LucideIcon } from "lucide-react";

export function Spec({ icon: Icon, label, value, color }: { icon: LucideIcon; label: string; value: string; color: string }) {
  return (
    <div className="border bg-black/40 p-3" style={{ borderColor: `${color}30` }}>
      <div className="flex items-center gap-2">
        <Icon className="h-3 w-3" style={{ color }} />
        <span className="mono text-[8px] uppercase tracking-widest text-white/40">{label}</span>
      </div>
      <div className="mono mt-1 truncate text-xs font-bold uppercase" style={{ color }}>
        {value}
      </div>
    </div>
  );
}
