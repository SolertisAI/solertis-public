"use client";

import { motion, AnimatePresence } from "framer-motion";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import type { LocalQuestion } from "./useEvaluation";

interface QuestionItemProps {
  q: LocalQuestion;
  idx: number;
  isExpanded: boolean;
  hasAnswer: boolean;
  onToggleExpand: () => void;
  answer: string;
  onChangeAnswer: (value: string) => void;
  disabled: boolean;
}

export function QuestionItem({
  q,
  idx,
  isExpanded,
  hasAnswer,
  onToggleExpand,
  answer,
  onChangeAnswer,
  disabled,
}: QuestionItemProps) {
  const { requireAuth } = useGuestGuard();

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: idx * 0.04 }}
      className="border border-white/5 bg-white/[0.02] overflow-hidden"
    >
      {/* Question header (clickable) */}
      <button
        onClick={onToggleExpand}
        className="w-full flex items-start gap-3 px-4 py-3.5 text-left hover:bg-white/[0.02] transition-colors"
      >
        <span className="flex-shrink-0 h-6 w-6 border border-white/10 bg-black/40 text-[10px] font-bold flex items-center justify-center text-white/50 mt-0.5 mono">
          {String(idx + 1).padStart(2, "0")}
        </span>
        <div className="flex-1 text-xs leading-relaxed font-medium">
          <span className="text-white/80">{q.question}</span>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0 mt-0.5">
          {hasAnswer && (
            <span className="h-2 w-2 rounded-full bg-[var(--accent-green)] shadow-[0_0_8px_var(--accent-green)]" />
          )}
          {isExpanded ? (
            <ChevronUp className="h-4 w-4 text-white/40" />
          ) : (
            <ChevronDown className="h-4 w-4 text-white/40" />
          )}
        </div>
      </button>

      {/* Expandable body */}
      <AnimatePresence>
        {isExpanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeInOut" }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-4 space-y-3 border-t border-white/5 bg-black/[0.15] pt-3">
              {/* User answer textarea */}
              <div>
                <label
                  htmlFor={q.id}
                  className="text-[9px] uppercase tracking-wider font-bold text-white/40 mb-1.5 block mono"
                >
                  Evaluación del comportamiento del nodo
                </label>
                <Textarea
                  id={q.id}
                  value={answer}
                  onChange={(e) => {
                    if (!requireAuth("guest.reason.expertSubmit")) return;
                    onChangeAnswer(e.target.value);
                  }}
                  onFocus={() => requireAuth("guest.reason.expertSubmit")}
                  placeholder={q.placeholder}
                  className="min-h-[100px] resize-y border-white/10 bg-black/40 text-xs text-white/80 placeholder:text-white/25 focus-visible:ring-1 focus-visible:ring-[var(--accent-violet)]"
                  disabled={disabled}
                />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
