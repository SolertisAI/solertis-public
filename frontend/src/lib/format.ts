export function formatCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseTimeAgoToMinutes(str: string): number {
  if (str.includes("min")) return parseInt(str) * 1;
  if (str.includes("hour")) return parseInt(str) * 60;
  if (str.includes("day")) return parseInt(str) * 1440;
  return 10000;
}
