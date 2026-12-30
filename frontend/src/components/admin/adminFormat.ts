export function formatCredits(cents: number): string {
  const abs = Math.abs(cents ?? 0);
  if (abs >= 100000) return `$${(abs / 100).toLocaleString()}`;
  if (abs >= 100) return `$${(abs / 100).toFixed(0)}`;
  return `$${(abs / 100).toFixed(2)}`;
}
