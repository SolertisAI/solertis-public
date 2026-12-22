import { X, Plus } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

export function StructuredListField({
  label, values, fieldKey, isOwner, onChange, onSave, onEdit, editing, onCancel, isUpdating, emptyText,
}: {
  label: string;
  values: string[];
  fieldKey: string;
  isOwner: boolean;
  onChange: (vals: string[]) => void;
  onSave: () => void;
  onEdit: () => void;
  editing: boolean;
  onCancel: () => void;
  isUpdating: boolean;
  emptyText?: string;
}) {
  const { t } = useLanguage();
  return (
    <div className="group">
      <div className="mono mb-1 flex items-center gap-2 text-[9px] font-bold uppercase tracking-widest text-white/40">
        {label}
      </div>
      {isOwner && editing ? (
        <div className="space-y-2">
          {values.map((v, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <span className="mono text-[10px] text-white/30">{String(idx + 1).padStart(2, '0')}</span>
              <input
                value={v}
                onChange={(e) => {
                  const updated = [...values];
                  updated[idx] = e.target.value;
                  onChange(updated);
                }}
                className="flex-1 rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
              />
              {values.length > 1 && (
                <button
                  onClick={() => onChange(values.filter((_, i) => i !== idx))}
                  className="text-white/30 hover:text-[var(--accent-red)] transition-colors"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
          <button
            onClick={() => onChange([...values, ''])}
            className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:text-white"
          >
            <Plus className="h-3 w-3" />
            {t("tabs.structured.add")}
          </button>
          <div className="flex items-center gap-2 pt-1">
            <button
              onClick={onSave}
              disabled={isUpdating}
              className="mono rounded bg-[var(--accent-cyan)]/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
            >
              {isUpdating ? 'Guardando...' : 'Guardar'}
            </button>
            <button onClick={onCancel} className="mono text-[10px] text-white/50 hover:text-white transition-colors">
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div
          className={`space-y-1 ${isOwner ? 'cursor-pointer' : ''}`}
          onClick={() => isOwner && onEdit()}
        >
          {values.length > 0 && values.some(v => v.trim()) ? (
            values.filter(v => v.trim()).map((v, idx) => (
              <div key={idx} className="flex items-start gap-2 text-sm leading-relaxed text-white/70">
                <span className="text-[var(--accent-cyan)] mt-0.5">›</span>
                <span>{v}</span>
              </div>
            ))
          ) : (
            <p className="text-sm text-white/30 italic">{emptyText || `Sin ${label.toLowerCase()}`}</p>
          )}
          {isOwner && (
            <div className="flex justify-end">
              <button
                onClick={(e) => { e.stopPropagation(); onEdit(); }}
                className="opacity-0 group-hover:opacity-100 transition-opacity mono text-[9px] uppercase tracking-widest text-[var(--accent-cyan)] bg-black/60 px-2 py-0.5 rounded"
              >
                Editar
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
