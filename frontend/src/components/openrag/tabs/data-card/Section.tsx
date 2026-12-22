import type { LucideIcon } from "lucide-react";

export function Section({ title, icon: Icon, action, children }: { title: string; icon?: LucideIcon; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="flex items-center justify-between mb-4">
        <h2 className="pixel-clean flex items-center gap-3 text-base uppercase tracking-wider">
          {Icon && <Icon className="h-4 w-4" style={{ color: "var(--accent-cyan)" }} />}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}
