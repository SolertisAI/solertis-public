"use client";

import { Database, Cloud } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

interface Props {
  value: "Neo4j" | "Pinecone";
  onChange: (engine: "Neo4j" | "Pinecone") => void;
}

const engines = [
  {
    id: "Neo4j" as const,
    labelKey: "create.creds.neo4j",
    subtitleKey: "create.creds.neo4jDesc",
    icon: Database,
  },
  {
    id: "Pinecone" as const,
    labelKey: "create.creds.pinecone",
    subtitleKey: "create.creds.pineconeDesc",
    icon: Cloud,
  },
];

export function DbEngineSelector({ value, onChange }: Props) {
  const { t } = useLanguage();
  return (
    <div className="flex flex-col gap-3">
      <label className="mono text-xs font-semibold uppercase tracking-[0.2em] text-[var(--accent-cyan)]">
        {t("create.creds.engineLabel")}
      </label>
      <div className="grid grid-cols-2 gap-3">
        {engines.map((engine) => {
          const isSelected = value === engine.id;
          const Icon = engine.icon;
          return (
            <button
              key={engine.id}
              type="button"
              onClick={() => onChange(engine.id)}
              className={`flex items-start gap-3 rounded-lg border p-4 text-left transition-all ${
                isSelected
                  ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 shadow-[0_0_12px_var(--accent-cyan)]/20"
                  : "border-white/10 bg-white/5 hover:border-white/20 hover:bg-white/[0.08]"
              }`}
            >
              <Icon
                className={`mt-0.5 h-5 w-5 shrink-0 ${
                  isSelected ? "text-[var(--accent-cyan)]" : "text-white/40"
                }`}
              />
              <div className="text-left">
                <div className={`text-sm font-semibold ${isSelected ? "text-white" : "text-white/60"}`}>
                  {t(engine.labelKey)}
                </div>
                <div className="mt-1 text-[10px] leading-relaxed text-white/35">
                  {t(engine.subtitleKey)}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
