import { X, Plus } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

export function StructuredField({
  label, value, editing, onChange, onSave, onCancel, isOwner, isUpdating, onEdit,
}: {
  label: string;
  value: string;
  editing: boolean;
  fieldKey: string;
  onChange: (v: string) => void;
  onSave: () => void;
  onEdit: () => void;
  onCancel: () => void;
  isOwner: boolean;
  isUpdating: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className="group">
      <div className="mono mb-1 flex items-center gap-2 text-[9px] font-bold uppercase tracking-widest text-white/40">
        {label}
        {isOwner && !editing && (
          <button onClick={onEdit} className="shrink-0 opacity-0 group-hover:opacity-100 transition-opacity mono text-[9px] uppercase tracking-widest text-[var(--accent-cyan)]">
            Editar
          </button>
        )}
      </div>
      {isOwner && editing ? (
        <div className="space-y-2">
          <textarea
            value={value}
            onChange={(e) => onChange(e.target.value)}
            rows={3}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-xs text-white outline-none focus:border-[var(--accent-cyan)] resize-y"
          />
          <div className="flex items-center gap-2">
            <button
              onClick={onSave}
              disabled={isUpdating}
              className="mono rounded bg-[var(--accent-cyan)]/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
            >
              {isUpdating ? "Guardando..." : "Guardar"}
            </button>
            <button
              onClick={onCancel}
              className="mono text-[10px] text-white/50 hover:text-white transition-colors"
            >
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-start justify-between gap-4">
          <p
            className={`flex-1 text-sm leading-relaxed text-white/70 ${isOwner ? 'cursor-pointer hover:text-white/90' : ''}`}
            onClick={() => isOwner && onEdit()}
          >
            {value || <span className="text-white/30 italic">{t("tabs.structured.notDefined")}</span>}
          </p>
          {isOwner && !editing && (
            <button
              onClick={() => onEdit()}
              className="mt-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity mono text-[9px] uppercase tracking-widest text-[var(--accent-cyan)] bg-black/60 px-2 py-0.5 rounded"
            >
              Editar
            </button>
          )}
        </div>
      )}
    </div>
  );
}
