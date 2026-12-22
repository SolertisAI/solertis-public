"use client";

import * as React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Bot, User, Sparkles, Loader2 } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ChatMessage } from "@/types/rag-node";
import { UnverifiedContextBadge } from "@/components/openrag/continuous-learning/UnverifiedContextBadge";
import { FeedbackButtons } from "@/components/openrag/continuous-learning/FeedbackButtons";

interface ChatHistoryProps {
  messages: ChatMessage[];
  isTyping: boolean;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  ragId: string;
}

function hasUnverifiedContext(msg: ChatMessage): boolean {
  if (msg.role !== "assistant") return false;
  return msg.retrieved_context?.some((c) => c.lifecycle !== "confirmed") ?? false;
}

/**
 * Ítem real al que apunta el feedback. H1: no usar `msg.id` sintético (`bot-…`),
 * sino el `data_id` del contexto recuperado, para que la señal S5 se acumule en
 * la entrada de ledger correcta (no una fantasma).
 */
function feedbackTargetId(msg: ChatMessage): string | null {
  if (msg.role !== "assistant") return null;
  const ctx = msg.retrieved_context?.find((c) => c.data_id != null);
  return ctx?.data_id != null ? String(ctx.data_id) : null;
}

export function ChatHistory({ messages, isTyping, scrollRef, ragId }: ChatHistoryProps) {
  return (
    <ScrollArea className="flex-1 min-h-0" ref={scrollRef}>
      <div className="px-4 sm:px-6 py-4 space-y-4 max-w-3xl mx-auto w-full">
        <AnimatePresence mode="popLayout">
          {messages.map((msg) => (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25 }}
              className={`flex gap-3 ${
                msg.role === "user" ? "justify-end" : "justify-start"
              }`}
            >
              {msg.role === "assistant" && (
                <div className="flex-shrink-0 h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center mt-0.5">
                  <Bot className="h-4 w-4 text-primary" />
                </div>
              )}
              <div
                className={`max-w-[80%] sm:max-w-[70%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                  msg.role === "user"
                    ? "bg-primary text-primary-foreground rounded-br-md"
                    : "bg-muted text-foreground rounded-bl-md"
                }`}
              >
                {msg.content}
                {msg.role === "assistant" && (
                  <div className="mt-2 flex flex-col gap-2">
                    <UnverifiedContextBadge unverified={hasUnverifiedContext(msg)} />
                    {msg.id !== "welcome-1" && (() => {
                      const targetId = feedbackTargetId(msg);
                      return targetId ? (
                        <FeedbackButtons ragId={ragId} messageId={targetId} />
                      ) : null;
                    })()}
                  </div>
                )}
              </div>
              {msg.role === "user" && (
                <div className="flex-shrink-0 h-8 w-8 rounded-lg bg-secondary flex items-center justify-center mt-0.5">
                  <User className="h-4 w-4 text-secondary-foreground" />
                </div>
              )}
            </motion.div>
          ))}
        </AnimatePresence>

        {/* Typing indicator */}
        {isTyping && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex gap-3 items-start"
          >
            <div className="flex-shrink-0 h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
              <Bot className="h-4 w-4 text-primary" />
            </div>
            <div className="bg-muted rounded-2xl rounded-bl-md px-4 py-3 flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-amber-500 animate-pulse" />
              <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              <span className="text-xs text-muted-foreground">
                Escribiendo...
              </span>
            </div>
          </motion.div>
        )}
      </div>
    </ScrollArea>
  );
}
