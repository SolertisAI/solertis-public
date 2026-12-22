"use client";
import { useCreateRag } from "@/context/CreateRagContext";
import { useLanguage } from "@/context/LanguageContext";

import { Key, Cpu } from "lucide-react";
import { StepHeader, StepFooter, FieldLabel, CyberTextarea } from "./FormPrimitives";
import { DbEngineSelector } from "./DbEngineSelector";
import { Neo4jCredsFields } from "./Neo4jCredsFields";
import { PineconeCredsFields } from "./PineconeCredsFields";


export function CredsStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();

  return (
    <>
      <StepHeader
        icon={Key}
        title={t("create.creds.title")}
        subtitle={t("create.creds.subtitle")}
      />

      <div className="flex max-w-2xl flex-col gap-8">
        <DbEngineSelector
          value={form.dbEngine}
          onChange={(v) =>
            setForm((f) => ({ ...f, dbEngine: v }))
          }
        />

        {form.dbEngine === "Neo4j" && <Neo4jCredsFields />}
        {form.dbEngine === "Pinecone" && <PineconeCredsFields />}

        {/* Cypher Retrieval (only for Neo4j) */}
        {form.dbEngine === "Neo4j" && (
          <div className="border border-white/5 bg-[#0a0a0c]/60 p-6 space-y-4 rounded-sm">
            <FieldLabel icon={Cpu}>{t("create.creds.cypherTitle")}</FieldLabel>
            <p className="mono text-[10px] text-white/40 leading-relaxed pb-2">
              {t("create.creds.cypherDesc")}
            </p>

            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={form.cypherRetrievalEnabled}
                onChange={(e) => setForm((f) => ({ ...f, cypherRetrievalEnabled: e.target.checked }))}
                className="h-4 w-4 accent-[var(--accent-cyan)]"
              />
              <span className="mono text-xs text-white/70">{t("create.creds.cypherEnable")}</span>
            </label>

            {form.cypherRetrievalEnabled && (
              <div className="space-y-2">
                <span className="mono text-[9px] uppercase text-white/30">{t("create.creds.cypherInstructions")}</span>
                <CyberTextarea
                  value={form.cypherInstructions}
                  onChange={(v) => setForm((f) => ({ ...f, cypherInstructions: v }))}
                  placeholder={t("create.creds.cypherInstructionsPlaceholder")}
                  rows={3}
                  className="w-full"
                />
                <p className="mono text-[7px] text-white/20">{t("create.creds.cypherInstructionsNote")}</p>
              </div>
            )}
          </div>
        )}
      </div>

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}
