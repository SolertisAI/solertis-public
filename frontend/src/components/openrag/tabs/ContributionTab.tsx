"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { contributionService, ApiRequestError } from "@/services";
import { ragService } from "@/services/ragService";
import { useTasks } from "@/hooks/useTasks";
import { useContributions } from "@/hooks/useContributions";
import { useLanguage } from "@/context/LanguageContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import {
  Search,
  SlidersHorizontal,
  ChevronDown,
  ArrowLeft,
  Info,
  MessageCircleQuestion,
  PenTool,
  Save,
  CheckCircle,
  Loader2,
  ChevronUp,
} from "lucide-react";
import type { ContributionTask } from "@/data/contributions";

interface ContributionTabProps {
  ragId: string;
  ragTitle: string;
  category: string;
  contributor: string;
  isOwner?: boolean;
}

type SubFilter = "all" | "yours" | "participated" | "open";

export function ContributionTab({
  ragId,
  ragTitle,
  category,
  contributor,
  isOwner = false,
}: ContributionTabProps) {
  const { t } = useLanguage();
  const [selectedTask, setSelectedTask] = useState<ContributionTask | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<SubFilter>("all");

  const { data: tasks = [], isLoading: loadingTasks } = useTasks(ragId);
  const { data: contributions = [], isLoading: loadingContributions } = useContributions(ragId);
  const loading = isOwner ? loadingContributions : loadingTasks;

  const availableTasks = useMemo(() => {
    return tasks.filter((t) =>
      t.title.toLowerCase().includes(search.toLowerCase()),
    );
  }, [tasks, search]);

  if (selectedTask) {
    return (
      <TaskView
        task={selectedTask}
        ragId={ragId}
        ragTitle={ragTitle}
        contributor={contributor}
        onBack={() => setSelectedTask(null)}
      />
    );
  }

  if (isOwner) {
    return (
      <div className="pb-20">
        <h2 className="pixel-clean mb-6 text-2xl uppercase tracking-wider">
          {t("tabs.contribution.receivedContributions")}
        </h2>
        <p className="mb-8 text-sm font-medium text-white/50">
          {t("tabs.contribution.reviewAndApprove")}
        </p>
        
        {loading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-cyan)]" />
          </div>
        ) : contributions.length === 0 ? (
          <div className="flex flex-col items-center justify-center border border-dashed border-white/10 bg-black/30 py-16 text-center">
            <p className="mono text-[10px] uppercase tracking-widest text-white/30">
              {t("tabs.contribution.noContributions")}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {contributions.map((c: any) => (
              <div key={c.id} className="border border-white/10 bg-black/50 p-6 rounded-md">
                <div className="flex justify-between items-start mb-4">
                  <div>
                    <h3 className="font-bold text-white text-lg">
                      {t("tabs.contribution.contributionFrom")} {c.users?.username || 'Usuario'}
                    </h3>
                    <span className="mono text-[10px] text-white/40">
                      {new Date(c.created_at).toLocaleString()}
                    </span>
                  </div>
                  <span className="mono border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 px-2 py-0.5 text-[10px] uppercase text-[var(--accent-cyan)]">
                    {c.status}
                  </span>
                </div>
                {/* Visualizar answers */}
                {c.correction?.answers && (
                  <div className="space-y-3 mt-4">
                    <h4 className="text-xs uppercase tracking-widest text-white/60 mb-2">Respuestas</h4>
                    {c.correction.answers.map((ans: any, idx: number) => (
                      <div key={idx} className="bg-white/5 p-3 rounded border border-white/10">
                        <p className="text-sm font-medium text-white/80 mb-2">{ans.question}</p>
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <p className="text-[10px] text-white/40 mb-1 uppercase tracking-widest">Esperada</p>
                            <p className="text-xs text-white/60 bg-black/40 p-2 rounded">{ans.expected_answer}</p>
                          </div>
                          <div>
                            <p className="text-[10px] text-[var(--accent-green)]/60 mb-1 uppercase tracking-widest">Aportada</p>
                            <p className="text-xs text-white/80 bg-[var(--accent-green)]/10 border border-[var(--accent-green)]/20 p-2 rounded">{ans.user_answer || "N/A"}</p>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {/* Visualizar free_contribution */}
                {c.correction?.free_contribution && (
                  <div className="mt-4 bg-white/5 p-3 rounded border border-white/10">
                    <h4 className="text-xs uppercase tracking-widest text-[var(--accent-amber)] mb-2">Aporte Libre</h4>
                    <p className="text-sm text-white/80">{c.correction.free_contribution}</p>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="pb-20">
      <h2 className="pixel-clean mb-6 text-2xl uppercase tracking-wider">
        {t("tabs.contribution.expertPanel")}
      </h2>
      <p className="mb-8 text-sm font-medium text-white/50">
        {t("tabs.contribution.tasksAvailable")}{" "}
        <span className="text-[var(--accent-cyan)]">{ragTitle}</span>.
      </p>

      {/* Search */}
      <div className="mb-6 flex items-center border border-white/10 bg-black/50 px-4 py-3 transition-colors focus-within:border-[var(--accent-green)]">
        <Search className="mr-3 h-5 w-5 text-white/40" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar bounties por título..."
          className="mono w-full bg-transparent text-sm text-white placeholder:text-white/30 focus:outline-none"
        />
        <button className="mono ml-4 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-white/50 transition-colors hover:text-[var(--accent-green)]">
          <SlidersHorizontal className="h-4 w-4" /> Filters
        </button>
      </div>

      {/* Sub-nav */}
      <div className="mb-6 flex items-center justify-between border-b border-white/10 pb-2">
        <div className="cyber-scroll flex gap-6 overflow-x-auto text-[10px] font-bold uppercase tracking-widest md:text-xs">
          {(
            [
              ["all", "Bounties Activos"],
              ["yours", "Mis Aportes"],
              ["participated", "Participados"],
              ["open", "Abiertos"],
            ] as const
          ).map(([key, label]) => (
            <span
              key={key}
              onClick={() => setFilter(key)}
              className={`cursor-pointer border-b-2 pb-2 whitespace-nowrap transition-colors ${
                filter === key
                  ? "border-[var(--accent-green)] text-[var(--accent-green)]"
                  : "border-transparent text-white/40 hover:text-white"
              }`}
            >
              {label}
            </span>
          ))}
        </div>
        <div className="flex cursor-pointer items-center gap-1 whitespace-nowrap text-[10px] font-bold uppercase tracking-widest text-white/60 hover:text-white md:text-xs">
          Hotness <ChevronDown className="h-4 w-4" />
        </div>
      </div>

      {/* Task cards grid */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {availableTasks.map((task) => (
          <div
            key={task.id}
            onClick={() => setSelectedTask(task)}
            className="content-card group flex cursor-pointer flex-col rounded-md p-6"
            style={{
              background: "#111114",
              border: "1px solid #222",
              transition: "all 0.2s ease",
            }}
          >
            <div className="mb-4 flex items-start justify-between">
              <div className="flex items-center gap-2 rounded-sm border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-bold uppercase tracking-widest text-white/50">
                <Info className="h-3 w-3" /> RLHF
              </div>
              <div className="flex items-center gap-1 rounded-full border border-white/20 bg-white/5 px-2 py-1 text-[var(--accent-green)] transition-colors group-hover:border-[var(--accent-green)] group-hover:text-[var(--accent-green)]">
                <ChevronUp className="h-3 w-3" />
                <span className="mono text-xs font-bold">
                  {task.questions.length}
                </span>
              </div>
            </div>
            <h3 className="mb-2 text-lg font-bold text-white group-hover:text-[var(--accent-green)]">
              {task.title}
            </h3>
            <p className="mb-4 line-clamp-2 text-xs text-white/60">
              {task.description}
            </p>
            <div className="mt-auto flex flex-wrap gap-2 border-t border-white/5 pt-4">
              <span className="mono text-[10px] text-white/40">
                {task.questions.length} preguntas
              </span>
              <span className="mono text-[10px] text-white/40">·</span>
              <span className="mono text-[10px] text-[var(--accent-cyan)]">
                {category}
              </span>
            </div>
          </div>
        ))}
        {availableTasks.length === 0 && (
          <div className="col-span-2 flex flex-col items-center justify-center border border-dashed border-white/10 bg-black/30 py-16 text-center">
            <p className="mono text-[10px] uppercase tracking-widest text-white/30">
              {">> No se encontraron bounties para "}
              <span className="text-[var(--accent-cyan)]">
                &ldquo;{search}&rdquo;
              </span>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/* === Task detailed view (Q/A pairs) === */

function TaskView({
  task,
  ragId,
  ragTitle,
  contributor,
  onBack,
}: {
  task: ContributionTask;
  ragId: string;
  ragTitle: string;
  contributor: string;
  onBack: () => void;
}) {
  const { t } = useLanguage();
  const { requireAuth } = useGuestGuard();
  // One answer per question, keyed by question id.
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const answeredCount = task.questions.filter(
    (q) => (answers[q.id] ?? "").trim().length > 0,
  ).length;
  const allAnswered = answeredCount === task.questions.length;

  function setAnswer(qId: string, value: string) {
    setAnswers((prev) => ({ ...prev, [qId]: value }));
  }

  async function handleSubmit() {
    if (!requireAuth("guest.reason.contribute")) return;
    if (!allAnswered || submitting) return;
    setSubmitting(true);

    try {
      // Bulk submit all answers in a single call to the backend.
      // The backend persists question + answer + contributor (from JWT)
      // and attributes them to the right RagNode (ragId).
      const payload = task.questions.map((q) => ({
        question_id: q.id,
        question: q.text,
        answer: answers[q.id],
      }));

      const result = await contributionService.submit(ragId, payload);

      setSubmitted(true);
      toast.success(t("tabs.contribution.sentSuccess"), {
        description: `${result.created.length} respuestas guardadas para ${ragTitle}.`,
      });
    } catch (err) {
      const message =
        err instanceof ApiRequestError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Intenta de nuevo";
      toast.error("Error al enviar", { description: message });
    } finally {
      setSubmitting(false);
    }
  }

  if (submitted) {
    return <SuccessView task={task} onBack={onBack} />;
  }

  return (
    <div className="pb-20">
      {/* Back button */}
      <button
        onClick={onBack}
        className="mono mb-8 flex w-max items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-white/50 transition-colors hover:text-[var(--accent-green)]"
      >
        <ArrowLeft className="h-4 w-4" /> {t("tabs.contribution.backToBounties")}
      </button>

      {/* Task header */}
      <div className="relative mb-10 overflow-hidden rounded-lg border border-white/10 bg-[#111114] p-6 md:p-8">
        <div className="absolute right-0 top-0 h-64 w-64 -translate-y-1/2 translate-x-1/2 rounded-full bg-[var(--accent-green)]/5 blur-3xl" />
        <div className="relative z-10 flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
          <div className="flex-grow">
            <h1 className="mb-3 text-2xl font-extrabold tracking-tight text-white md:text-4xl">
              {task.title}
            </h1>
            <p className="mb-5 text-sm font-medium text-[var(--accent-cyan)]">
              {task.description}
            </p>
          </div>
          <div className="flex-shrink-0 rounded-lg border border-white/10 bg-black/40 p-4 text-center min-w-[160px]">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-widest text-white/50">
              Progreso
            </span>
            <span className="mono block text-3xl font-black text-[var(--accent-cyan)]">
              {answeredCount}
              <span className="text-white/30">/{task.questions.length}</span>
            </span>
            <span className="mt-1 block text-[10px] text-white/50">
              respuestas completadas
            </span>
          </div>
        </div>
      </div>

      {/* Instructions */}
      <div className="mb-8 flex items-center gap-2 border-b border-white/10 pb-4 text-sm font-medium text-white/60">
        <Info className="h-5 w-5 text-[var(--accent-amber)]" />
        Revisa la pregunta realizada por el usuario y proporciona la respuesta
        correcta o corrige el contexto fallido.
      </div>

      {/* Q/A pairs */}
      <div className="mb-8 space-y-10">
        {task.questions.map((q, idx) => (
          <QABox
            key={q.id}
            index={idx}
            text={q.text}
            placeholder={q.placeholder}
            value={answers[q.id] ?? ""}
            onChange={(v) => setAnswer(q.id, v)}
          />
        ))}
      </div>

      {/* Submit */}
      <div className="flex justify-end border-t border-white/10 pb-8 pt-8">
        <button
          onClick={handleSubmit}
          disabled={!allAnswered || submitting}
          className="flex items-center gap-3 bg-[var(--accent-green)] px-8 py-4 text-sm font-black uppercase tracking-widest text-black transition-all hover:bg-white hover:shadow-[0_0_20px_rgba(0,255,157,0.6)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {submitting ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" /> Enviando...
            </>
          ) : (
            <>
              <CheckCircle className="h-5 w-5" /> {t("tabs.contribution.submitForReview")}
              Revisión
            </>
          )}
        </button>
      </div>
    </div>
  );
}

function QABox({
  index,
  text,
  placeholder,
  value,
  onChange,
}: {
  index: number;
  text: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const { t } = useLanguage();
  const { requireAuth } = useGuestGuard();
  return (
    <div>
      {/* Question box */}
      <div
        className="q-box relative rounded-t-md border border-l-[3px] border-b-0 border-white/10 border-l-[var(--accent-red)] bg-[#0a0a0c] p-5"
        style={{ borderLeftColor: "var(--accent-red)" }}
      >
        <div className="mb-3 flex items-center gap-2">
          <MessageCircleQuestion className="h-4 w-4 text-[var(--accent-red)]" />
          <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--accent-red)]">
            Pregunta #{String(index + 1).padStart(2, "0")}
          </span>
        </div>
        <p className="mono text-sm italic text-white/90 md:text-base">
          &ldquo;{text}&rdquo;
        </p>
      </div>
      {/* Answer box */}
      <div className="a-box flex flex-col gap-3 rounded-b-md border border-t-0 border-white/10 bg-[#111114] p-5 transition-all focus-within:border-[var(--accent-cyan)]">
        <label className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)]">
          <PenTool className="h-3 w-3" /> {t("tabs.contribution.expertCorrection")}
        </label>
        <textarea
          value={value}
          onChange={(e) => {
            if (!requireAuth("guest.reason.contribute")) return;
            onChange(e.target.value);
          }}
          onFocus={() => requireAuth("guest.reason.contribute")}
          placeholder={placeholder}
          className="cyber-scroll min-h-[120px] w-full resize-y rounded-md border border-white/10 bg-black/40 p-4 text-sm text-white outline-none transition-colors focus:border-[var(--accent-cyan)]/50"
        />
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            onClick={() => {
              if (!requireAuth("guest.reason.contribute")) return;
              if (value.trim()) {
                toast.success("Borrador guardado", {
                  description: t("tabs.contribution.draftSavedDesc"),
                });
              }
            }}
            className="flex items-center gap-2 rounded-sm bg-white/5 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white transition-all hover:bg-[var(--accent-cyan)] hover:text-black"
          >
            <Save className="h-3 w-3" /> {t("tabs.contribution.saveDraft")}
          </button>
        </div>
      </div>
    </div>
  );
}

function SuccessView({
  task,
  onBack,
}: {
  task: ContributionTask;
  onBack: () => void;
}) {
  const { t } = useLanguage();
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center">
      <div className="relative mb-8">
        <div className="absolute inset-0 animate-ping rounded-full bg-[var(--accent-green)]/20" />
        <div className="relative flex h-24 w-24 items-center justify-center rounded-full border border-[var(--accent-green)] bg-black/60">
          <CheckCircle className="h-10 w-10 text-[var(--accent-green)]" />
        </div>
      </div>
      <h2 className="pixel-clean mb-3 text-xl uppercase tracking-wider text-[var(--accent-green)]">
        {t("tabs.contribution.contributionSent")}
      </h2>
      <p className="mono max-w-md text-[10px] uppercase tracking-widest text-white/40">
        {">> "}{task.questions.length} respuestas guardadas en el backend
      </p>
      <p className="mt-6 max-w-md text-sm leading-relaxed text-white/50">
        {t("tabs.contribution.reviewNote")}
      </p>
      <button
        onClick={onBack}
        className="btn-cyber-green mt-8 flex items-center gap-2 px-6 py-3 text-xs uppercase tracking-widest"
      >
        <ArrowLeft className="h-4 w-4" /> {t("tabs.contribution.backToBounties")}
      </button>
    </div>
  );
}
