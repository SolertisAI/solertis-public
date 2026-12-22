"use client";

/**
 * ConfidenceRatio — ratio 👍/(👍+👎) SIEMPRE acompañado de su intervalo de
 * confianza Wilson 95%. Evita que 3/3 engañe frente a 300/300 (F4).
 */

import { wilsonInterval, wilsonLowerBound } from "@/lib/stats/wilson";
import { cn } from "@/lib/utils";

interface ConfidenceRatioProps {
  likes: number;
  dislikes: number;
  className?: string;
  /** Muestra el límite inferior (ranking) en lugar del ratio crudo. */
  ranking?: boolean;
}

export function ConfidenceRatio({ likes, dislikes, className, ranking = false }: ConfidenceRatioProps) {
  const interval = wilsonInterval(likes, dislikes);
  const total = likes + dislikes;

  if (total === 0 || !interval) {
    return (
      <span className={cn("text-xs text-muted-foreground", className)}>
        Sin votos todavía
      </span>
    );
  }

  const shown = ranking ? wilsonLowerBound(likes, dislikes) : interval.point;
  const pct = Math.round(shown * 100);

  return (
    <span
      className={cn("inline-flex items-center gap-1.5 text-xs", className)}
      title={`Wilson 95%: ${(interval.low * 100).toFixed(0)}%–${(interval.high * 100).toFixed(0)}% · n=${total}`}
    >
      <span className="font-medium tabular-nums">{pct}%</span>
      <span className="text-muted-foreground">
        ({likes}👍 / {dislikes}👎)
      </span>
    </span>
  );
}
