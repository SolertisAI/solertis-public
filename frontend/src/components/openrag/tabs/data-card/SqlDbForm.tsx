"use client";

import React, { memo } from "react";
import { Database } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

interface SqlDbFormProps {
  connectionString: string;
  onConnectionStringChange: (val: string) => void;
  dbType: string;
  onDbTypeChange: (val: string) => void;
  tablesToIngest: string;
  onTablesToIngestChange: (val: string) => void;
  columnMapping: string;
  onColumnMappingChange: (val: string) => void;
}

const DB_ENGINES = [
  { value: "postgresql", label: "PostgreSQL" },
];

export const SqlDbForm = memo(function SqlDbForm({
  connectionString,
  onConnectionStringChange,
  dbType,
  onDbTypeChange,
  tablesToIngest,
  onTablesToIngestChange,
  columnMapping,
  onColumnMappingChange,
}: SqlDbFormProps) {
  const { t } = useLanguage();
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4 rounded-sm border border-white/5 bg-[#111114] p-4">
        <Database className="h-5 w-5 text-white/40 flex-shrink-0" />
        <span className="text-xs text-white/60 mono">
          {t("tabs.sql.externalDbConnection")}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="flex flex-col gap-1">
          <span className="mono text-[8px] uppercase tracking-widest text-white/40">
            Connection String
          </span>
          <input
            type="password"
            value={connectionString}
            onChange={(e) => onConnectionStringChange(e.target.value)}
            placeholder="postgresql://user:password@host:5432/dbname"
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)] placeholder:text-white/20"
          />
        </div>

        <div className="flex flex-col gap-1">
          <span className="mono text-[8px] uppercase tracking-widest text-white/40">
            {t("tabs.sql.dbEngine")}
          </span>
          <select
            value={dbType}
            onChange={(e) => onDbTypeChange(e.target.value)}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
          >
            {DB_ENGINES.map((e) => (
              <option key={e.value} value={e.value}>
                {e.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1 md:col-span-2">
          <span className="mono text-[8px] uppercase tracking-widest text-white/40">
            {t("tabs.sql.tablesToIngest")}
          </span>
          <textarea
            value={tablesToIngest}
            onChange={(e) => onTablesToIngestChange(e.target.value)}
            placeholder="usuarios&#10;transacciones&#10;productos"
            rows={3}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)] placeholder:text-white/20 resize-vertical"
          />
        </div>

        <div className="flex flex-col gap-1 md:col-span-2">
          <span className="mono text-[8px] uppercase tracking-widest text-white/40">
            {t("tabs.sql.columnMapping")}
          </span>
          <input
            type="text"
            value={columnMapping}
            onChange={(e) => onColumnMappingChange(e.target.value)}
            placeholder='{"usuarios": {"nombre": "name", "correo": "email"}}'
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)] placeholder:text-white/20"
          />
        </div>
      </div>
    </div>
  );
});
