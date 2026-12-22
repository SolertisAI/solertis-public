export function MetricBlock({ label, value, accent }: { label: string; value: number | null; accent: string }) {
  let displayValue = "N/A";
  if (value !== null) {
    const percentage = value > 1 ? value : value * 100;
    displayValue = `${percentage.toFixed(1)}%`;
  }

  return (
    <div className="border border-white/10 bg-black/40 p-3">
      <div className="mono text-[8px] uppercase tracking-widest text-white/40">{label}</div>
      <div className="pixel mt-1 text-xl" style={{ color: accent }}>
        {displayValue}
      </div>
    </div>
  );
}
