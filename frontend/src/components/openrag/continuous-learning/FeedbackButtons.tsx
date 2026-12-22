"use client";

/**
 * FeedbackButtons — feedback explícito 👍/👎 del consumidor (capa 4).
 */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { utilityService } from "@/services/utilityService";
import { useGuestGuard } from "@/hooks/useGuestGuard";

interface FeedbackButtonsProps {
  ragId: string;
  messageId: string;
}

export function FeedbackButtons({ ragId, messageId }: FeedbackButtonsProps) {
  const { requireAuth } = useGuestGuard();
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");

  const submit = async (helpful: boolean) => {
    if (state === "sending") return;
    if (!requireAuth("guest.reason.expertSubmit")) return;
    setState("sending");
    try {
      await utilityService.submitFeedback(ragId, messageId, helpful);
      setState("sent");
    } catch {
      setState("error");
    }
  };

  if (state === "sent") {
    return <span className="text-xs text-muted-foreground">Gracias por tu feedback.</span>;
  }

  return (
    <div className="flex items-center gap-1.5">
      <Button
        size="sm"
        variant="ghost"
        aria-label="Respuesta útil"
        disabled={state === "sending"}
        onClick={() => submit(true)}
      >
        👍
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label="Respuesta no útil"
        disabled={state === "sending"}
        onClick={() => submit(false)}
      >
        👎
      </Button>
      {state === "error" && (
        <span className="text-xs text-destructive">No se pudo enviar.</span>
      )}
    </div>
  );
}
