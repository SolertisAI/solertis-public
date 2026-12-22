"use client";

import { Info, X } from "lucide-react";
import type { RagNetwork } from "@/data/rags";
import { useLanguage } from "@/context/LanguageContext";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

function MetadataItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-white/5 bg-black/20 px-3 py-2">
      <span className="mono block text-[10px] uppercase tracking-widest text-white/40">
        {label}
      </span>
      <span className="text-sm text-white/70">{value || "—"}</span>
    </div>
  );
}

interface AboutNodeDialogProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  node: RagNetwork;
}

export function AboutNodeDialog({
  open,
  onOpenChange,
  node,
}: AboutNodeDialogProps) {
  const { t } = useLanguage();
  const sd = node.structuredDescription;
  const hasStructured =
    sd &&
    (sd.generalDescription ||
      sd.specializationAreas?.length ||
      sd.recommendedUses?.length ||
      sd.limitations?.length ||
      sd.otherDetails);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="cyber-scroll max-h-[85vh] w-[95vw] max-w-2xl overflow-y-auto border border-white/10 bg-[#0a0a0c] p-0">
        {/* Top accent stripe */}
        <div
          className="h-1 w-full"
          style={{
            background:
              "linear-gradient(90deg, transparent, var(--accent-cyan), transparent)",
          }}
        />

        <DialogHeader className="border-b border-white/5 px-6 pb-4 pt-5">
          <DialogTitle className="pixel-clean flex items-center gap-3 text-xl uppercase tracking-wider">
            <Info className="h-5 w-5 text-[var(--accent-cyan)]" />
            {t("dashboard.about.title").replace("{title}", node.title)}
          </DialogTitle>
          <DialogDescription className="mono text-[10px] uppercase tracking-widest text-white/40">
            {">> STRUCTURED_DESCRIPTION"}
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 py-5 space-y-5">
          {hasStructured ? (
            <>
              {/* {t("dashboard.about.generalDescription")} */}
              {sd!.generalDescription && (
                <div>
                  <span className="mono mb-1 block text-sm font-bold uppercase tracking-widest text-white/60">
                    {t("dashboard.about.generalDescription")}
                  </span>
                  <p className="text-sm leading-relaxed text-white/70">
                    {sd!.generalDescription}
                  </p>
                </div>
              )}

              {/* Áreas de Especialización */}
              {sd!.specializationAreas &&
                sd!.specializationAreas.filter(Boolean).length > 0 && (
                  <div>
                    <span className="mono mb-1.5 block text-sm font-bold uppercase tracking-widest text-white/60">
{t("dashboard.about.specializationAreas")}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {sd!.specializationAreas
                        .filter(Boolean)
                        .map((area, i) => (
                          <span
                            key={i}
                            className="mono border border-white/10 bg-black/40 px-2 py-1 text-[10px] text-white/60"
                          >
                            {area}
                          </span>
                        ))}
                    </div>
                  </div>
                )}

              {/* Usos Recomendados */}
              {sd!.recommendedUses &&
                sd!.recommendedUses.filter(Boolean).length > 0 && (
                  <div>
                    <span className="mono mb-1.5 block text-sm font-bold uppercase tracking-widest text-white/60">
{t("dashboard.about.recommendedUses")}
                    </span>
                    <ul className="space-y-1">
                      {sd!.recommendedUses
                        .filter(Boolean)
                        .map((use, i) => (
                          <li
                            key={i}
                            className="flex items-start gap-2 text-sm text-white/70"
                          >
                            <span className="mt-0.5 text-[var(--accent-cyan)]">
                              {"›"}
                            </span>
                            <span>{use}</span>
                          </li>
                        ))}
                    </ul>
                  </div>
                )}

              {/* {t("dashboard.about.limitations")} */}
              {sd!.limitations &&
                sd!.limitations.filter(Boolean).length > 0 && (
                  <div>
                    <span className="mono mb-1.5 block text-sm font-bold uppercase tracking-widest text-white/60">
                      {t("dashboard.about.limitations")}
                    </span>
                    <ul className="space-y-1">
                      {sd!.limitations
                        .filter(Boolean)
                        .map((lim, i) => (
                          <li
                            key={i}
                            className="flex items-start gap-2 text-sm text-white/70"
                          >
                            <span className="mt-0.5 text-white/30">{"—"}</span>
                            <span>{lim}</span>
                          </li>
                        ))}
                    </ul>
                  </div>
                )}

              {/* Otros Detalles */}
              {sd!.otherDetails && (
                <div>
                  <span className="mono mb-1 block text-sm font-bold uppercase tracking-widest text-white/60">
{t("dashboard.about.otherDetails")}
                  </span>
                  <p className="text-sm leading-relaxed text-white/50 italic">
                    {sd!.otherDetails}
                  </p>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-5">
              {node.longDescription ? (
                <div>
                  <span className="mono mb-1 block text-sm font-bold uppercase tracking-widest text-white/60">
                    {t("dashboard.about.generalDescription")}
                  </span>
                  <p className="text-sm leading-relaxed text-white/70">
                    {node.longDescription}
                  </p>
                </div>
              ) : node.shortDescription ? (
                <div>
                  <span className="mono mb-1 block text-sm font-bold uppercase tracking-widest text-white/60">
                    {t("dashboard.about.description")}
                  </span>
                  <p className="text-sm leading-relaxed text-white/70">
                    {node.shortDescription}
                  </p>
                </div>
              ) : null}

              {!node.longDescription && !node.shortDescription && !hasStructured && (
                <p className="text-sm leading-relaxed text-white/50 italic">
                  {t("dashboard.about.noDescription")}
                </p>
              )}

              <div className="grid grid-cols-2 gap-3">
                <MetadataItem label={t("dashboard.about.creator")} value={node.owner} />
                <MetadataItem label={t("dashboard.about.license")} value={node.license as string} />
                <MetadataItem label={t("dashboard.about.price")} value={node.pricingModel === "free" ? t("dashboard.about.free") : (node.pricingModel as string)} />
                <MetadataItem label={t("dashboard.about.database")} value={node.dbEngine as string} />
                <MetadataItem label={t("dashboard.about.inferenceModel")} value={node.inferenceModel} />
                <MetadataItem label={t("dashboard.about.embedding")} value={node.embeddingModel} />
                <MetadataItem label={t("dashboard.about.dimensions")} value={String(node.dimensions)} />
                <MetadataItem label={t("dashboard.about.topK")} value={String(node.topK)} />
                <MetadataItem label="Entidades" value={String(node.entities)} />
              </div>

              {node.limitations && Array.isArray(node.limitations) && node.limitations.length > 0 && (
                <div>
                  <span className="mono mb-1.5 block text-sm font-bold uppercase tracking-widest text-white/60">
                    {t("dashboard.about.limitations")}
                  </span>
                  <ul className="space-y-1">
                    {node.limitations.map((lim: string, i: number) => (
                      <li key={i} className="flex items-start gap-2 text-sm text-white/70">
                        <span className="mt-0.5 text-white/30">{"—"}</span>
                        <span>{lim}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
