"use client";
import { useCreateRag } from "@/context/CreateRagContext";
import type { RagasMetrics } from "@/data/create-rag";

import { Award, Coins, Ban, Target, CheckCircle2 } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import {
  StepHeader,
  StepFooter,
} from "./FormPrimitives";


export function RewardStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();

  function setRewardEnabled(v: boolean) {
    setForm((f) => ({ ...f, rewardEnabled: v }));
  }

  function toggleMetric(metric: keyof RagasMetrics) {
    setForm((f) => ({
      ...f,
      ragasMetrics: {
        ...f.ragasMetrics,
        [metric]: !f.ragasMetrics[metric],
      },
    }));
  }

  return (
    <>
      <StepHeader
        icon={Award}
        title={t("create.reward.title")}
        subtitle={t("create.reward.subtitle")}
      />

      <div className="flex max-w-2xl flex-col gap-8">
        {/* Toggle */}
        <div className="flex flex-col gap-4 sm:flex-row">
          <ToggleCard
            active={form.rewardEnabled}
            onClick={() => setRewardEnabled(true)}
            icon={Coins}
            label={t("create.reward.active")}
          />
          <ToggleCard
            active={!form.rewardEnabled}
            onClick={() => setRewardEnabled(false)}
            icon={Ban}
            label={t("create.reward.inactive")}
            inactive
          />
        </div>

        {form.rewardEnabled && (
          <div className="flex flex-col gap-6">
            {/* Info Panel */}
            <div className="input-group relative overflow-hidden rounded-sm border border-[var(--accent-cyan)]/30 bg-black/40 p-5">
              <div className="absolute -right-4 -top-4 h-16 w-16 rounded-full bg-[var(--accent-cyan)]/10 blur-xl"></div>
              <h4 className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[var(--accent-cyan)]">
                <Target className="h-4 w-4" />
                The Quality & Reputation Formula
              </h4>
              <p className="mono text-[10px] leading-relaxed text-white/70">
                Este nodo utiliza el framework <strong>RAGAS</strong> para evaluar objetivamente las contribuciones. 
                El valor aportado por un especialista se mide mediante el <strong>Semantic Lift (ΔQ)</strong>, 
                calculado como la suma de las mejoras en las dimensiones seleccionadas.
                <br /><br />
                <span className="text-[var(--accent-green)]">
                  ΔQ se convierte directamente en <strong>Puntos de Calidad</strong> (Trust Score).
                </span>
              </p>
            </div>

            {/* Campaign Config */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="mb-2 block text-[10px] font-bold uppercase tracking-widest text-white/50">
                  {t("create.reward.startDate")}
                </label>
                <input
                  type="datetime-local"
                  value={form.campaignStartDate}
                  onChange={(e) => setForm((f) => ({ ...f, campaignStartDate: e.target.value }))}
                  className="input-field mono w-full text-xs"
                />
              </div>
              <div>
                <label className="mb-2 block text-[10px] font-bold uppercase tracking-widest text-white/50">
                  {t("create.reward.endDate")}
                </label>
                <input
                  type="datetime-local"
                  value={form.campaignEndDate}
                  onChange={(e) => setForm((f) => ({ ...f, campaignEndDate: e.target.value }))}
                  className="input-field mono w-full text-xs"
                />
              </div>
              <div>
                <label className="mb-2 block text-[10px] font-bold uppercase tracking-widest text-white/50">
                  {t("create.reward.prizePool")}
                </label>
                <input
                  type="number"
                  min="0"
                  value={form.campaignPrizePool || ""}
                  onChange={(e) => setForm((f) => ({ ...f, campaignPrizePool: Number(e.target.value) }))}
                  className="input-field mono w-full text-xs"
                  placeholder="Ej: 100"
                />
              </div>
            </div>

            {/* Metrics */}
            <div>
              <label className="mb-3 block text-[10px] font-bold uppercase tracking-widest text-white/50">
                {t("create.reward.dimensions")}
              </label>
              
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <MetricOption
                  active={form.ragasMetrics.faithfulness}
                  onClick={() => toggleMetric("faithfulness")}
                  title="Faithfulness (F)"
                  description={t("create.reward.faithfulnessDesc")}
                />
                <MetricOption
                  active={form.ragasMetrics.answerRelevance}
                  onClick={() => toggleMetric("answerRelevance")}
                  title="Answer Relevance (AR)"
                  description={t("create.reward.answerRelevanceDesc")}
                />
                <MetricOption
                  active={form.ragasMetrics.contextPrecision}
                  onClick={() => toggleMetric("contextPrecision")}
                  title="Context Precision (CP)"
                  description={t("create.reward.contextPrecisionDesc")}
                />
                <MetricOption
                  active={form.ragasMetrics.contextRecall}
                  onClick={() => toggleMetric("contextRecall")}
                  title="Context Recall (CR)"
                  description={t("create.reward.contextRecallDesc")}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}

function ToggleCard({
  active,
  onClick,
  icon: Icon,
  label,
  inactive,
}: {
  active: boolean;
  onClick: () => void;
  icon: typeof Coins;
  label: string;
  inactive?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div
      onClick={onClick}
      className={`input-group flex-1 cursor-pointer rounded-sm p-6 text-center transition-all ${
        active
          ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/5 shadow-[0_0_15px_rgba(0,242,255,0.1)]"
          : "opacity-60 hover:opacity-100"
      }`}
    >
      <Icon
        className={`mx-auto mb-2 h-6 w-6 ${
          active ? "text-[var(--accent-cyan)]" : "text-white/50"
        }`}
      />
      <span
        className={`text-sm font-bold uppercase tracking-widest ${
          active ? "text-white" : "text-white/50"
        }`}
      >
        {label}
      </span>
      {inactive && !active && (
        <span className="sr-only">{t("create.reward.srDisabled")}</span>
      )}
    </div>
  );
}

function MetricOption({
  active,
  onClick,
  title,
  description,
}: {
  active: boolean;
  onClick: () => void;
  title: string;
  description: string;
}) {
  return (
    <div
      onClick={onClick}
      className={`input-group relative cursor-pointer overflow-hidden rounded-sm p-4 transition-colors ${
        active
          ? "border-[var(--accent-green)]/50 bg-[var(--accent-green)]/5"
          : "border-white/10 hover:border-white/30"
      }`}
    >
      <div className="mb-1 flex items-start justify-between gap-2">
        <h5
          className={`text-xs font-bold uppercase tracking-wider ${
            active ? "text-[var(--accent-green)]" : "text-white"
          }`}
        >
          {title}
        </h5>
        <div
          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
            active
              ? "border-[var(--accent-green)] bg-[var(--accent-green)]"
              : "border-white/30"
          }`}
        >
          {active && <CheckCircle2 className="h-3 w-3 text-black" />}
        </div>
      </div>
      <p className="mono pr-4 text-[9px] text-white/50">{description}</p>
    </div>
  );
}
