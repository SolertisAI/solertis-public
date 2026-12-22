"use client";

/**
 * UnverifiedContextBadge — marcado «Contexto no verificado» (E2).
 * Señala que el contexto recuperado aún no pasó validación independiente.
 */

import { Badge } from "@/components/ui/badge";

interface UnverifiedContextBadgeProps {
  unverified: boolean;
  className?: string;
}

export function UnverifiedContextBadge({ unverified, className }: UnverifiedContextBadgeProps) {
  if (!unverified) return null;
  return (
    <Badge variant="secondary" className={className} title="Este contexto aún no fue validado de forma independiente.">
      Contexto no verificado
    </Badge>
  );
}
