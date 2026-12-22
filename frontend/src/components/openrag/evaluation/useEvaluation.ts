"use client";

import { useState, useEffect, useRef } from "react";
import { ragService } from "@/services/ragService";
import type { RagNetwork } from "@/data/rags";
import type { BenchmarkQuestion } from "@/types/rag-node";
import { useStarStatus } from "@/hooks/useStarStatus";

export interface LocalQuestion extends BenchmarkQuestion {
  placeholder?: string;
}

interface UseEvaluationProps {
  node: RagNetwork;
  onStarToggle?: (ragId: string, starred: boolean, newStars: number) => void;
}

export function useEvaluation({ node, onStarToggle }: UseEvaluationProps) {
  const { starred, starCount, starLoading, toggleStar: handleToggleStar } = useStarStatus(node.id, node.stars, onStarToggle);

  const [questions, setQuestions] = useState<LocalQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [tasks, setTasks] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [freeContribution, setFreeContribution] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    async function loadData() {
      setIsLoading(true);
      try {
        // 1. Cargar las tareas de evaluación correspondientes al nodo
        const fetchedTasks = await ragService.getTasks(node.id);
        setTasks(fetchedTasks);

        if (fetchedTasks && fetchedTasks.length > 0) {
          // Tomamos la primera tarea de la lista (generalmente la de la categoría del nodo)
          const activeTask = fetchedTasks[0];
          const mappedQuestions = (activeTask.questions || []).map((q: any) => ({
            id: q.id,
            question: q.text,
            expected_answer: "", // La base de datos no incluye expected_answer por diseño
            user_answer: "",
            placeholder: q.placeholder || "Escribe la respuesta esperada o análisis del modelo...",
          }));

          setQuestions(mappedQuestions);
          setAnswers(
            Object.fromEntries(mappedQuestions.map((q: any) => [q.id, ""]))
          );
          
          // Expandir la primera pregunta por defecto para guiar al usuario
          if (mappedQuestions.length > 0) {
            setExpandedIds(new Set([mappedQuestions[0].id]));
          }
        }
      } catch (error) {
        console.error("Error al cargar datos del formulario de evaluación:", error);
      } finally {
        setIsLoading(false);
      }
    }

    loadData();
  }, [node.id]);

  const answeredCount = Object.values(answers).filter((a) => a.trim()).length;
  const progressPct = questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : 0;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const updateAnswer = (id: string, value: string) => {
    setAnswers((prev) => ({ ...prev, [id]: value }));
  };

  const handleSubmit = async () => {
    setIsSubmitting(true);

    try {
      const activeTaskId = tasks[0]?.id || null;

      const payload = questions.map((q) => ({
        question_id: q.id,
        question: q.question,
        user_answer: answers[q.id] ?? "",
      }));

      const correctionData: any = {
        answers: payload,
      };

      if (freeContribution.trim()) {
        correctionData.free_contribution = freeContribution;
      }

      await ragService.submitContribution(node.id, {
        taskId: activeTaskId,
        correction: correctionData,
      });

      setSubmitted(true);
    } catch (e) {
      console.error("Error al enviar contribución:", e);
    } finally {
      setIsSubmitting(false);
    }
  };

  return {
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
  };
}
