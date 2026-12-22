"use client";

export interface JupyterCell {
  cell_type: "code" | "markdown" | "raw";
  source: string | string[];
  outputs?: Array<{
    output_type: string;
    text?: string | string[];
    data?: Record<string, string | string[]>;
  }>;
  execution_count?: number | null;
}

function cellSource(source: string | string[]): string {
  return Array.isArray(source) ? source.join("") : source;
}

export function NotebookCellView({ cell, index }: { cell: JupyterCell; index: number }) {
  const src = cellSource(cell.source);
  const isCode = cell.cell_type === "code";
  const isMarkdown = cell.cell_type === "markdown";

  return (
    <div className="border border-white/5 bg-[#111114] rounded-sm overflow-hidden">
      <div className="flex items-center gap-3 px-3 py-1.5 bg-black/40 border-b border-white/5">
        <span className="mono text-[8px] uppercase tracking-widest text-white/30">
          {cell.cell_type}
        </span>
        {isCode && cell.execution_count != null && (
          <span className="mono text-[8px] text-[var(--accent-cyan)]/60">
            [{cell.execution_count}]
          </span>
        )}
        <span className="mono text-[8px] text-white/20">Cell {index + 1}</span>
      </div>

      {src && (
        <pre
          className={`mono overflow-x-auto p-4 text-xs leading-relaxed whitespace-pre-wrap ${
            isMarkdown ? "text-white/70" : "text-white/85"
          }`}
        >
          <code>{src}</code>
        </pre>
      )}

      {isCode && cell.outputs && cell.outputs.length > 0 && (
        <div className="border-t border-white/5 bg-black/60">
          {cell.outputs.map((out, oi) => {
            const text =
              out.text
                ? Array.isArray(out.text) ? out.text.join("") : out.text
                : out.data?.["text/plain"]
                ? Array.isArray(out.data["text/plain"])
                  ? (out.data["text/plain"] as string[]).join("")
                  : (out.data["text/plain"] as string)
                : null;

            return text ? (
              <pre
                key={oi}
                className="mono overflow-x-auto px-4 py-2 text-[10px] leading-relaxed text-[var(--accent-green)]/80 whitespace-pre-wrap"
              >
                {text}
              </pre>
            ) : null;
          })}
        </div>
      )}
    </div>
  );
}
