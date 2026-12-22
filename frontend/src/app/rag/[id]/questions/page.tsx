"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Footer } from "@/components/openrag/Footer";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useRag } from "@/hooks/useRagQueries";
import { ragService } from "@/services/ragService";
import { toast } from "sonner";
import { UserPlus, Save, ArrowLeft, Type } from "lucide-react";
import {
  InputGroup,
  FieldLabel,
  CyberTextarea,
  CyberInput,
} from "@/components/openrag/create-rag/FormPrimitives";

export default function QuestionsRoute({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const router = useRouter();
  const { profile, user, loading: authLoading } = useAuth();
  const { t } = useLanguage();
  
  const { data: rag, isLoading: isRagLoading, error } = useRag(resolvedParams.id);
  
  const [questions, setQuestions] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (rag && user) {
      if (rag.owner !== profile?.username) {
        toast.error(t("dashboard.questions.noPermission"));
        router.push(`/rag/${rag.id}`);
        return;
      }
      
      const loadTasks = async () => {
        try {
          const tasks = await ragService.getTasks(rag.id);
          // If there are specific tasks, use their questions. Otherwise start with empty or default ones.
          // Note: The backend will fallback to generic tasks if no specific ones exist.
          // Let's filter out general tasks or show them for editing
          const specificTasks = tasks.filter((t: any) => t.category === "custom" || t.category === rag.category);
          if (specificTasks.length > 0 && specificTasks[0].questions) {
            setQuestions(specificTasks[0].questions);
          } else {
            // General tasks fallback was loaded. We probably don't want to edit those. Start empty.
            setQuestions([]);
          }
        } catch (e) {
          console.error(e);
        } finally {
          setIsLoading(false);
        }
      };
      
      loadTasks();
    }
  }, [rag, profile, router]);

  const addQuestion = () => {
    setQuestions((q) => [
      ...q,
      { id: `q-new-${Date.now()}`, text: "", placeholder: "" }
    ]);
  };

  const updateQuestion = (id: string, field: string, value: string) => {
    setQuestions((q) => q.map(item => item.id === id ? { ...item, [field]: value } : item));
  };

  const removeQuestion = (id: string) => {
    setQuestions((q) => q.filter(item => item.id !== id));
  };

  const saveQuestions = async () => {
    try {
      setIsSaving(true);
      await ragService.updateQuestions(resolvedParams.id, questions);
      toast.success(t("dashboard.questions.updated"));
      router.push(`/rag/${resolvedParams.id}`);
    } catch (e: any) {
      console.error("Save Questions Error:", e);
      toast.error(`${t("dashboard.questions.saveError")}: ${e.message || t("dashboard.questions.unknownError")}`);
    } finally {
      setIsSaving(false);
    }
  };

  if (authLoading || isRagLoading || isLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
        <span className="mt-4 mono text-[10px] uppercase tracking-widest text-white/40">
          {t("dashboard.questions.loading")}
        </span>
      </div>
    );
  }

  if (!user) {
    router.replace(`/rag/${resolvedParams.id}`);
    return null;
  }

  if (error || !rag) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <h1 className="text-xl text-red-500 font-bold">Error 404</h1>
        <p className="text-white/60 mb-4">{t("dashboard.questions.nodeNotFound")}</p>
        <button onClick={() => router.push("/")} className="text-[var(--accent-cyan)] hover:underline">
          {t("dashboard.questions.backToHome")}
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      <main className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8">
        
        <button
          onClick={() => router.push(`/rag/${rag.id}`)}
          className="mb-8 flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-white/40 transition-colors hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("dashboard.questions.backToNode")}
        </button>

        <div className="mb-12">
          <h1 className="pixel-clean text-3xl font-bold tracking-tight text-white sm:text-4xl">
            {t("dashboard.questions.manageTitle")}
          </h1>
          <p className="mt-4 max-w-2xl text-lg text-white/60">
            {t("dashboard.questions.nodeLabel")}: <span className="text-[var(--accent-cyan)]">{rag.title}</span>
          </p>
        </div>

        <div className="bg-black/40 border border-white/10 p-6 rounded-lg mb-8">
          <FieldLabel icon={UserPlus}>{t("dashboard.questions.contributorQuestions")}</FieldLabel>
          <p className="mb-4 text-xs text-white/50">
            {t("dashboard.questions.description")}
          </p>

          <div className="flex flex-col gap-6">
            {questions.map((q, idx) => (
              <div key={q.id} className="relative rounded-lg border border-white/10 bg-black/20 p-4">
                <span className="mono absolute left-4 top-4 text-xs font-bold text-white/20">
                  #{String(idx + 1).padStart(2, "0")}
                </span>
                
                <div className="ml-8 flex flex-col gap-4">
                  <InputGroup className="flex-col !gap-2">
                    <div className="flex items-center gap-2">
                      <Type className="h-4 w-4 text-[var(--accent-cyan)]" />
                      <span className="mono text-[10px] uppercase text-white/40">{t("dashboard.questions.question")}</span>
                    </div>
                    <CyberTextarea
                      value={q.text || ""}
                      onChange={(v) => updateQuestion(q.id, "text", v)}
                      placeholder={t("dashboard.questions.questionPlaceholder")}
                      rows={2}
                      className="w-full"
                    />
                  </InputGroup>
                </div>
                
                <button
                  onClick={() => removeQuestion(q.id)}
                  className="absolute right-4 top-4 text-white/30 transition-colors hover:text-[var(--accent-red)]"
                  title={t("dashboard.questions.deleteQuestion")}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
              </div>
            ))}
            
            {questions.length === 0 && (
              <div className="py-8 text-center border border-dashed border-white/10">
                <p className="text-white/40 text-sm">{t("dashboard.questions.noQuestions")}</p>
                <p className="text-white/30 text-xs mt-1">{t("dashboard.questions.defaultQuestions")}</p>
              </div>
            )}
          </div>

          <button
            onClick={addQuestion}
            className="mt-6 flex w-max items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:text-white"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12h14" />
              <path d="M12 5v14" />
            </svg>
            {t("dashboard.questions.addQuestion")}
          </button>
        </div>

        <div className="flex justify-end border-t border-white/10 pt-6">
          <button
            onClick={saveQuestions}
            disabled={isSaving}
            className="flex items-center justify-center gap-2 rounded bg-[var(--accent-cyan)] px-8 py-3 text-sm font-bold uppercase tracking-widest text-black transition-all hover:bg-[var(--accent-cyan)]/90 hover:shadow-[0_0_20px_var(--accent-cyan)] disabled:opacity-50"
          >
            <Save className="h-5 w-5" />
            {isSaving ? t("dashboard.questions.saving") : t("dashboard.questions.saveQuestions")}
          </button>
        </div>
      </main>
      <Footer />
    </div>
  );
}
