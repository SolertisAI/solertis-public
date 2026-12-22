/**
 * Intervalo de confianza Wilson (95%) para conteos 👍/👎.
 * Espejo frontend de backend/lib/wilson.js (mantener sincronizados).
 *
 * Uso: el ranking del marketplace usa `wilsonLowerBound` para que muestras
 * pequeñas (3/3) no rankeen como muestras grandes (300/300).
 */

export interface WilsonInterval {
  /** Total de votos. */
  n: number;
  /** Ratio crudo likes / n. */
  point: number;
  /** Límite inferior (95%). */
  low: number;
  /** Límite superior (95%). */
  high: number;
}

export function wilsonInterval(
  likes: number,
  dislikes: number,
  z = 1.96,
): WilsonInterval | null {
  const n = likes + dislikes;
  if (n === 0) return null;

  const p = likes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;

  return {
    n,
    point: p,
    low: Math.max(0, centre - margin),
    high: Math.min(1, centre + margin),
  };
}

export function wilsonLowerBound(likes: number, dislikes: number, z = 1.96): number {
  const interval = wilsonInterval(likes, dislikes, z);
  return interval ? interval.low : 0;
}
