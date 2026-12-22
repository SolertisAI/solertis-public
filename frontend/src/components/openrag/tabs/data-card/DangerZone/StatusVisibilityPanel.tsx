"use client";
import { useLanguage } from "@/context/LanguageContext";

interface StatusVisibilityPanelProps {
  ragStatus: string;
  ragVisibility: string | undefined;
  isUpdatingStatus: boolean;
  isUpdatingVisibility: boolean;
  onStatusChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  onVisibilityChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
}

export function StatusVisibilityPanel({
  ragStatus,
  ragVisibility,
  isUpdatingStatus,
  isUpdatingVisibility,
  onStatusChange,
  onVisibilityChange,
}: StatusVisibilityPanelProps) {
  const { t } = useLanguage();
  return (
    <>
      <div className="mb-6 flex items-center gap-4 border-b border-white/10 pb-6">
        <label className="mono text-xs font-bold uppercase tracking-widest text-white/70">
          {t("tabs.dangerZone.status.title")}
        </label>
        <select
          value={ragStatus}
          onChange={onStatusChange}
          disabled={isUpdatingStatus}
          className="mono border border-white/20 bg-black px-3 py-1 text-xs uppercase tracking-widest text-white outline-none focus:border-[var(--accent-cyan)] disabled:opacity-50"
        >
          <option value="online">{t("tabs.dangerZone.online")}</option>
          <option value="degraded">{t("tabs.dangerZone.degraded")}</option>
        </select>
        {isUpdatingStatus && <span className="mono text-[10px] text-[var(--accent-cyan)]">{t("tabs.dangerZone.status.updating")}</span>}
      </div>

      <div className="mb-6 flex items-center gap-4 border-b border-white/10 pb-6">
        <label className="mono text-xs font-bold uppercase tracking-widest text-white/70">
          {t("tabs.dangerZone.visibility.title")}
        </label>
        <select
          value={ragVisibility || "public"}
          onChange={onVisibilityChange}
          disabled={isUpdatingVisibility}
          className="mono border border-white/20 bg-black px-3 py-1 text-xs uppercase tracking-widest text-white outline-none focus:border-[var(--accent-cyan)] disabled:opacity-50"
        >
          <option value="public">{t("tabs.dangerZone.visibility.public")}</option>
          <option value="private">{t("tabs.dangerZone.visibility.private")}</option>
        </select>
        {isUpdatingVisibility && <span className="mono text-[10px] text-[var(--accent-cyan)]">{t("tabs.dangerZone.status.updating")}</span>}
        <span className="mono text-[9px] text-white/40">
          {ragVisibility === 'private' ? t("tabs.dangerZone.visibility.onlyYou") : t("tabs.dangerZone.visibility.visibleAll")}
        </span>
      </div>
    </>
  );
}
