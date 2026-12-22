"use client";

import { motion } from "framer-motion";
import { useState, useEffect, useMemo } from "react";
import {
  ArrowLeft,
  Send,
  Bot,
  Loader2,
  Target,
  HelpCircle,
  Star,
  Check,
  Info,
  Coins,
  Clock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StarRating } from "./star-rating";
import type { RagNetwork } from "@/data/rags";
import { useEvaluation } from "./evaluation/useEvaluation";
import { QuestionItem } from "./evaluation/QuestionItem";
import { AboutNodeDialog } from "./AboutNodeDialog";
import { useLanguage } from "@/context/LanguageContext";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { ragService } from "@/services/ragService";

interface EvaluationFormProps {
  node: RagNetwork;
  onBack: () => void;
  onStarToggle?: (ragId: string, starred: boolean, newStars: number) => void;
}

export function EvaluationForm({ node, onBack, onStarToggle }: EvaluationFormProps) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const { requireAuth } = useGuestGuard();
  const {
    starred,
    starCount,
    starLoading,
    handleToggleStar,
    questions,
    answers,
    tasks,
    isLoading,
    expandedIds,
    freeContribution,
    setFreeContribution,
    isSubmitting,
    submitted,
    scrollRef,
    answeredCount,
    progressPct,
    toggleExpand,
    updateAnswer,
    handleSubmit,
  } = useEvaluation({ node, onStarToggle });
  const latestEval = node.evaluationResults?.[0] ?? null;
  const [showAbout, setShowAbout] = useState(false);
  const [activeCampaign, setActiveCampaign] = useState<any>(node.activeCampaign || null);
  const isCompNode = node.isCompetition || !!node.competitionPrize || (node.rewardPoolCents ?? 0) > 0 || !!activeCampaign;
  const prizeDisplay = node.competitionPrize || (node.rewardPoolCents ? `$${(node.rewardPoolCents / 100).toFixed(0)}` : "$500");

  useEffect(() => {
    if (isCompNode && node.id) {
      if (node.activeCampaign) {
        setActiveCampaign(node.activeCampaign);
      } else if (user) {
        // Solo consulta el fallback si hay sesión (los invitados ya reciben la campaña embebida).
        ragService.getActiveCampaign(node.id).then((camp) => {
          if (camp) setActiveCampaign(camp);
        }).catch(() => {});
      }
    }
  }, [node.id, isCompNode, node.activeCampaign, user]);

  const campaignEndDate = activeCampaign?.end_date || node.campaignEndDate;

  const formattedEndDate = useMemo(() => {
    let dateToFormat = campaignEndDate;

    // Fallback: Si el nodo es competencia pero no tiene fecha de fin explícita,
    // calcular a +30 días del inicio/creación para garantizar su visualización.
    if (!dateToFormat && isCompNode) {
      const base = activeCampaign?.start_date || node.campaignStartDate;
      const d = base ? new Date(base) : new Date();
      d.setDate(d.getDate() + 30);
      dateToFormat = d.toISOString();
    }

    if (!dateToFormat) return null;
    const d = new Date(dateToFormat);
    if (isNaN(d.getTime())) return dateToFormat;
    return d.toLocaleString("es-AR", {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }, [campaignEndDate, activeCampaign?.start_date, node.campaignStartDate, isCompNode]);

  if (isLoading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-background min-h-[400px]">
        <Loader2 className="h-8 w-8 text-primary animate-spin mb-3" />
         <p className="mono text-xs text-muted-foreground uppercase tracking-widest">
          {t("dashboard.eval.loading")}
         </p>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, x: 30 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -30 }}
      transition={{ duration: 0.3, ease: "easeInOut" }}
      className="flex flex-col h-full min-h-0 bg-[var(--bg-deep)]"
    >
      {/* Header */}
      <header className="flex items-center gap-3 px-4 sm:px-6 py-4 border-b border-white/5 bg-[#050506]/80 backdrop-blur-xl flex-shrink-0">
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 flex-shrink-0 border border-white/10 text-white/60 hover:text-white hover:bg-white/5"
          onClick={onBack}
          aria-label={t("dashboard.chat.backToList")}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>

        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className="h-10 w-10 border border-[var(--accent-violet)]/30 bg-[var(--accent-violet)]/5 flex items-center justify-center flex-shrink-0">
            <Bot className="h-5 w-5 text-[var(--accent-violet)]" />
          </div>
          <div className="min-w-0">
            <h2 className="font-semibold text-sm text-foreground truncate">
              {node.title}
            </h2>
            <StarRating rating={starCount} size="sm" className="mt-0.5" />
          </div>
        </div>

        {/* Star Button */}
        <button
          onClick={handleToggleStar}
          disabled={starLoading}
          title={starred ? t("dashboard.chat.unstar") : t("dashboard.chat.star")}
          className={`mono flex items-center gap-1.5 border px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider transition-all hover:scale-105 active:scale-95 disabled:opacity-50 ${
            starred
              ? "border-amber-500 bg-amber-500/15 text-amber-400 hover:text-amber-300"
              : "border-white/10 bg-white/5 text-white/40 hover:border-amber-500 hover:text-amber-400"
          }`}
        >
          <Star className={`h-3.5 w-3.5 transition-all ${starred ? "fill-current text-amber-400" : ""}`} />
          <span>{starCount >= 1000 ? `${(starCount / 1000).toFixed(1)}k` : starCount}</span>
        </button>

        {node.category && (
          <Badge
            variant="outline"
            className="text-[10px] px-2 py-0.5 font-medium border-[var(--accent-violet)]/30 bg-[var(--accent-violet)]/10 text-[var(--accent-violet)] uppercase tracking-wider hidden sm:inline-flex"
          >
            {node.category}
          </Badge>
        )}
      </header>

      {/* Benchmark bar */}
      <div className="flex items-center gap-4 px-4 sm:px-6 py-2 border-b border-white/5 bg-[#08080c] flex-shrink-0 flex-wrap">
        <div className="flex items-center gap-1.5 text-[11px] mono">
          <span className="text-white/40">FAITHFULNESS</span>
          <span className="font-bold text-[var(--accent-cyan)]">
            {latestEval?.faithfulness != null ? `${(latestEval.faithfulness * 100).toFixed(1)}%` : "N/A"}
          </span>
        </div>
        <div className="w-px h-3 bg-white/10" />
        <div className="flex items-center gap-1.5 text-[11px] mono">
          <span className="text-white/40">ANS.RELEVANCE</span>
          <span className="font-bold text-[var(--accent-green)]">
            {latestEval?.answer_relevance != null ? `${(latestEval.answer_relevance * 100).toFixed(1)}%` : "N/A"}
          </span>
        </div>
        <div className="w-px h-3 bg-white/10" />
        <div className="flex items-center gap-1.5 text-[11px] mono">
          <span className="text-white/40">CTX.PRECISION</span>
          <span className="font-bold text-amber-400">
            {latestEval?.context_precision != null ? `${(latestEval.context_precision * 100).toFixed(1)}%` : "N/A"}
          </span>
        </div>
        <div className="w-px h-3 bg-white/10" />
        <div className="flex items-center gap-1.5 text-[11px] mono">
          <span className="text-white/40">CTX.RECALL</span>
          <span className="font-bold text-rose-400">
            {latestEval?.context_recall != null ? `${(latestEval.context_recall * 100).toFixed(1)}%` : "N/A"}
          </span>
        </div>
        {questions.length > 0 && (
          <>
            <div className="w-px h-3 bg-white/10" />
            <div className="flex items-center gap-2 text-[11px] mono">
              <HelpCircle className="h-3.5 w-3.5 text-white/40" />
              <span className="text-white/40">
                {answeredCount}/{questions.length} EVALUADAS
              </span>
            </div>
            {/* Progress mini bar */}
            <div className="flex-1 max-w-[100px] h-1.5 border border-white/10 bg-black/40 overflow-hidden ml-auto hidden xs:block">
              <motion.div
                className="h-full bg-[var(--accent-violet)]"
                initial={{ width: 0 }}
                animate={{ width: `${progressPct}%` }}
                transition={{ duration: 0.3 }}
              />
            </div>
            <span className="text-[11px] font-bold text-white/80 mono hidden xs:inline">
              {progressPct}%
            </span>
          </>
        )}
      </div>

      {/* Success state */}
      {submitted ? (
        <div className="flex-1 flex items-center justify-center px-4 bg-[var(--bg-deep)]">
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="text-center max-w-sm border border-white/10 bg-black/30 p-8 rounded-xl"
          >
            <div className="h-16 w-16 bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto mb-4 rounded-xl">
              <Check className="h-8 w-8 text-[var(--accent-green)]" />
            </div>
            <h3 className="font-semibold text-lg text-white mono uppercase tracking-wider">
              {t("dashboard.eval.submitted")}
            </h3>
            <p className="text-xs text-white/60 mt-3 leading-relaxed">
              {answeredCount > 0 ? (
                <>
                  {t("dashboard.eval.submittedText")
                    .replace("{count}", String(answeredCount))
                    .replace("{plural}", answeredCount !== 1 ? "s" : "")
                    .replace("{freeText}", freeContribution.trim() ? ` ${t("dashboard.eval.freeContribution")}` : "")
                    .replace("{title}", node.title)}
                </>
              ) : freeContribution.trim() ? (
                <>
                  {t("dashboard.eval.submittedFree").replace("{title}", node.title)}
                </>
              ) : null}
            </p>
            <Button
              variant="outline"
              className="mt-6 border-white/10 text-white/80 hover:text-white hover:bg-white/5"
              onClick={onBack}
            >
              <ArrowLeft className="h-4 w-4 mr-2" />
              {t("dashboard.chat.backToList")}
            </Button>
          </motion.div>
        </div>
      ) : (
        /* Scrollable area containing Questions, Free Contribution & Social Feedback */
        <ScrollArea className="flex-1 min-h-0" ref={scrollRef}>
          <div className="w-full px-4 md:px-12 lg:px-16 xl:px-20 py-6">
            <div className="flex flex-col lg:flex-row gap-8 w-full items-start">
              
              {/* Left Column: Form Questions & Feedback Input */}
              <div className="flex-1 w-full space-y-6 min-w-0">
                {/* Tareas / Preguntas de benchmark */}
                {questions.length > 0 ? (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 mb-1 pl-1">
                      <Target className="h-4 w-4 text-[var(--accent-violet)]" />
                       <h3 className="text-xs font-bold text-white/80 mono uppercase tracking-widest">
                        {t("dashboard.eval.benchmarkTitle").replace("{title}", tasks[0]?.title || "General")}
                       </h3>
                    </div>
                    {tasks[0]?.description && (
                      <p className="text-xs text-white/40 pl-1 -mt-1 leading-relaxed">
                        {tasks[0].description}
                      </p>
                    )}
                    
                    <div className="space-y-3 pt-2">
                      {questions.map((q, idx) => (
                        <QuestionItem
                          key={q.id}
                          q={q}
                          idx={idx}
                          isExpanded={expandedIds.has(q.id)}
                          hasAnswer={answers[q.id]?.trim().length > 0}
                          onToggleExpand={() => toggleExpand(q.id)}
                          answer={answers[q.id] ?? ""}
                          onChangeAnswer={(val) => updateAnswer(q.id, val)}
                          disabled={isSubmitting}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="border border-dashed border-white/10 p-6 text-center bg-white/[0.01]">
                    <HelpCircle className="h-6 w-6 text-white/30 mx-auto mb-2" />
                     <p className="text-xs text-white/60">
                      {t("dashboard.eval.noTasks")}
                     </p>
                  </div>
                )}

                {/* Aporte libre */}
                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: questions.length * 0.04 }}
                  className="border border-dashed border-[var(--accent-violet)]/30 bg-[var(--accent-violet)]/[0.02]"
                >
                  <div className="px-4 pt-4 pb-2">
                    <div className="flex items-center gap-2 mb-1">
                      <HelpCircle className="h-4 w-4 text-[var(--accent-violet)]" />
                       <h3 className="text-xs font-bold text-white/80 mono uppercase tracking-widest">
                        {t("dashboard.eval.freeTitle")}
                       </h3>
                     </div>
                     <p className="text-[11px] text-white/40 leading-relaxed">
                      {t("dashboard.eval.freeDesc")}
                    </p>
                  </div>
                  <div className="px-4 pb-4 space-y-3 pt-1">
                    <div>
                      <label
                        htmlFor="free-question"
                        className="text-[9px] uppercase tracking-wider font-bold text-white/40 mb-1.5 block mono"
                      >
                        {t("dashboard.eval.freeLabel")}
                      </label>
                      <Textarea
                        id="free-question"
                        value={freeContribution}
                        onChange={(e) => setFreeContribution(e.target.value)}
                        placeholder={t("dashboard.eval.freePlaceholder")}
                        className="min-h-[100px] resize-y border-white/10 bg-black/40 text-xs text-white/80 placeholder:text-white/25 focus-visible:ring-1 focus-visible:ring-[var(--accent-violet)]"
                        disabled={isSubmitting}
                      />
                    </div>
                  </div>
                </motion.div>
              </div>

              {/* Right Column: Node specs & Community Feedback (Social Feed) */}
              <div className="w-full lg:w-80 xl:w-[380px] flex-shrink-0 space-y-6">
                {/* Node info card */}
                <div className="border border-white/5 bg-[#0a0a0c]/60 p-5 space-y-4">
                  <div className="space-y-1">
                    <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{t("dashboard.eval.agentSpec")}</span>
                    <h4 className="font-bold text-sm text-white uppercase">{node.title}</h4>
                    <p className="text-[10px] text-white/50 leading-relaxed pt-1">{node.shortDescription}</p>
                  </div>
                  <div className="space-y-1.5 mono text-[9px] text-white/60 border-t border-white/5 pt-3">
                    <div className="flex justify-between">
                      <span>{t("dashboard.eval.owner")}:</span>
                      <span className="text-[var(--accent-cyan)] font-bold">@{node.owner}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>{t("dashboard.eval.engine")}:</span>
                      <span className="text-white/80 font-bold uppercase">{node.dbEngine}</span>
                    </div>
                  </div>

                  {/* About this Node trigger */}
                  <button
                    onClick={() => setShowAbout(true)}
                    className="mono flex items-center gap-1.5 border border-white/10 bg-black/40 px-3 py-2 text-[9px] font-bold uppercase tracking-widest text-white/40 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)] w-full"
                  >
                    <Info className="h-3 w-3" />
{t("dashboard.eval.aboutThisNode")}
                  </button>

                  {/* Reward Pool & Campaign End Date Display */}
                  {isCompNode && (
                    <div className="border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 p-3 rounded-sm mt-3 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Coins className="h-4 w-4 text-[var(--accent-cyan)]" />
                          <span className="mono text-[9px] font-bold uppercase tracking-wider text-[var(--accent-cyan)]">{t("dashboard.eval.rewardPool")}</span>
                        </div>
                        <span className="mono text-xs font-black text-[var(--accent-cyan)]">{prizeDisplay}</span>
                      </div>

                      <div className="border-t border-[var(--accent-cyan)]/15 pt-2 space-y-1">
                        <div className="flex items-center justify-between mono text-[9px]">
                          <span className="text-white/50 flex items-center gap-1.5">
                            <Clock className="h-3.5 w-3.5 text-[var(--accent-cyan)] shrink-0" />
                            <span>{t("dashboard.eval.campaignEndsAt")}:</span>
                          </span>
                          <span className="font-bold text-[var(--accent-cyan)]">
                            {formattedEndDate || "En evaluación (30 días)"}
                          </span>
                        </div>
                        <p className="text-[8px] text-white/40 leading-tight pt-0.5 mono">
                          {t("dashboard.eval.settlementNotice")}
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Licencia del Nodo */}
                <div className="border border-white/5 bg-[#0a0a0c]/60 p-5 space-y-2">
                  <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{t("dashboard.eval.license")}</span>
                  <div className="flex justify-between items-center mono text-[10px]">
                    <span className="text-white/40">{t("dashboard.eval.licenseLabel")}:</span>
                    <span className="text-[var(--accent-cyan)] font-bold uppercase">{node.license || "MIT"}</span>
                  </div>
                </div>
              </div>

            </div>
          </div>
        </ScrollArea>
      )}

      {/* Submit footer */}
      {!submitted && (
        <div className="border-t border-white/5 bg-[#050506]/80 backdrop-blur-sm px-4 sm:px-6 py-3 flex-shrink-0">
          <div className="w-full px-4 md:px-12 lg:px-16 xl:px-20 flex items-center justify-between">
            <p className="text-xs text-white/40 mono uppercase tracking-wider">
              {answeredCount === questions.length && questions.length > 0 && !freeContribution.trim()
                ? t("dashboard.eval.statusComplete")
                : answeredCount > 0 || freeContribution.trim()
                  ? t("dashboard.eval.statusReady")
                  : t("dashboard.eval.statusEmpty")}
            </p>
            <Button
              onClick={() => { if (requireAuth("guest.reason.expertSubmit")) handleSubmit(); }}
              disabled={isSubmitting || (answeredCount === 0 && !freeContribution.trim())}
              className="btn-cyber rounded-none border border-white/25 hover:border-[var(--accent-violet)] text-xs h-9 px-4"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  {t("dashboard.eval.sending")}
                </>
              ) : (
                <>
                  <Send className="h-4 w-4 mr-2" />
                  {t("dashboard.eval.submit")}
                </>
              )}
            </Button>
          </div>
        </div>
      )}

      <AboutNodeDialog open={showAbout} onOpenChange={setShowAbout} node={node} />
    </motion.div>
  );
}