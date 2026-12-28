"use client";

import { useState, useEffect } from "react";
import { useLanguage } from "@/context/LanguageContext";

interface DailyChatLimitPanelProps {
  dailyChatLimitPerUser: number;
  isUpdating: boolean;
  onSave: (limit: number) => void;
}

export function DailyChatLimitPanel({
  dailyChatLimitPerUser,
  isUpdating,
  onSave,
}: DailyChatLimitPanelProps) {
  const { t } = useLanguage();
  const [inputValue, setInputValue] = useState<string>(String(dailyChatLimitPerUser));

  useEffect(() => {
    setInputValue(String(dailyChatLimitPerUser));
  }, [dailyChatLimitPerUser]);

  const parsedLimit =
    inputValue.trim() === ""
      ? 0
      : Math.max(0, Math.min(100000, Math.floor(Number(inputValue) || 0)));

  const handleChange = (raw: string) => {
    if (raw === "") {
      setInputValue("");
      return;
    }
    const clamped = Math.max(0, Math.min(100000, Math.floor(Number(raw) || 0)));
    setInputValue(String(clamped));
  };

  const handleBlur = () => {
    setInputValue(String(parsedLimit));
  };

  const hasChanges = parsedLimit !== dailyChatLimitPerUser;

  return (
    <div className="mb-6 border-b border-white/10 pb-6">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor="dailyChatLimitInput"
          className="mono text-xs font-bold uppercase tracking-widest text-white/70"
        >
          {t("tabs.dangerZone.chatLimit.title")}
        </label>
        <span className="mono text-[10px] uppercase tracking-wider text-[var(--accent-cyan)]">
          {parsedLimit === 0 ? t("tabs.dangerZone.chatLimit.unlimitedHint") : `${parsedLimit} / 24h`}
        </span>
      </div>
      <p className="mb-3 text-xs leading-relaxed text-white/50">
        {t("tabs.dangerZone.chatLimit.description")}
      </p>
      <div className="flex items-center gap-4">
        <input
          id="dailyChatLimitInput"
          type="number"
          value={inputValue}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={handleBlur}
          disabled={isUpdating}
          min={0}
          max={100000}
          step={1}
          className="mono w-28 border border-white/20 bg-black px-3 py-1 text-xs uppercase tracking-widest text-white outline-none focus:border-[var(--accent-cyan)] disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => onSave(parsedLimit)}
          disabled={isUpdating || !hasChanges}
          className="mono rounded bg-white/10 px-3 py-1 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
        >
          {isUpdating
            ? t("tabs.dangerZone.chatLimit.saving")
            : t("tabs.dangerZone.chatLimit.save")}
        </button>
      </div>
    </div>
  );
}
