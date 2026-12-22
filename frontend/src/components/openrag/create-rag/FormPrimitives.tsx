"use client";

import type { LucideIcon } from "lucide-react";
import type { EvaluationModelEntry } from "@/data/create-rag";
import { useState, useEffect, useRef } from "react";
import { useProviderOptions, useProviderModelIds } from "@/hooks/useRegistry";
import { useLanguage } from "@/context/LanguageContext";

/** Cyberpunk-styled form input wrapper. */
export function InputGroup({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`input-group rounded-sm border border-white/10 bg-black/40 p-4 transition-all focus-within:border-[var(--accent-cyan)] focus-within:bg-[#111114]/80 focus-within:shadow-[0_0_15px_rgba(0,242,255,0.1)] ${className}`}
    >
      {children}
    </div>
  );
}

export function FieldLabel({
  icon: Icon,
  children,
  hint,
}: {
  icon?: LucideIcon;
  children: React.ReactNode;
  hint?: React.ReactNode;
}) {
  return (
    <label className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-white/50">
      {Icon && <Icon className="h-3 w-3" />}
      {children}
      {hint}
    </label>
  );
}

export function MiniLabel({ children }: { children: React.ReactNode }) {
  return (
    <label className="mb-1 block text-[8px] font-bold uppercase tracking-widest text-[var(--accent-cyan)]">
      {children}
    </label>
  );
}

export function Field({
  label,
  icon,
  hint,
  children,
}: {
  label: string;
  icon?: LucideIcon;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div>
      <FieldLabel icon={icon} hint={hint}>
        {label}
      </FieldLabel>
      {children}
    </div>
  );
}

export function StepHeader({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: LucideIcon;
  title: string;
  subtitle: string;
}) {
  return (
    <div className="mb-10 flex-shrink-0">
      <div className="mb-2 flex items-center gap-3">
        <Icon className="h-6 w-6 text-[var(--accent-cyan)]" />
        <h1 className="text-3xl font-extrabold uppercase tracking-tight text-white md:text-4xl">
          {title}
        </h1>
      </div>
      <p className="mono text-sm text-[var(--accent-cyan)] opacity-70">{subtitle}</p>
    </div>
  );
}

export function StepFooter({
  onBack,
  onNext,
  nextLabel,
  onDeploy,
  deployLabel,
  canProceed = true,
}: {
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  onDeploy?: () => void;
  deployLabel?: string;
  canProceed?: boolean;
}) {
  const { t } = useLanguage();
  const resolvedNextLabel = nextLabel || t("create.common.next");
  const resolvedDeployLabel = deployLabel || t("create.common.deploy");
  return (
    <div className="mt-auto flex flex-col items-center justify-between gap-4 border-t border-white/5 pt-8 sm:flex-row">
      {onBack ? (
        <button
          onClick={onBack}
          className="btn-ghost flex w-full items-center justify-center gap-2 px-8 py-4 text-sm uppercase tracking-widest sm:w-auto"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m12 19-7-7 7-7" />
            <path d="M19 12H5" />
          </svg>
          {t("create.common.back")}
        </button>
      ) : (
        <div />
      )}

      {onDeploy ? (
        <button
          onClick={onDeploy}
          disabled={!canProceed}
          className="flex w-full items-center justify-center gap-3 bg-[var(--accent-green)] px-10 py-4 text-sm font-black uppercase tracking-widest text-black transition-all hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
            <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
            <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
            <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
          </svg>
          {resolvedDeployLabel}
        </button>
      ) : (
        onNext && (
          <button
            onClick={onNext}
            disabled={!canProceed}
            className="btn-cyber flex w-full items-center justify-center gap-3 px-10 py-4 text-sm uppercase tracking-widest disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto"
          >
            {resolvedNextLabel}
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12h14" />
              <path d="m12 5 7 7-7 7" />
            </svg>
          </button>
        )
      )}
    </div>
  );
}

/** Generic input with cyberpunk styling baked in. */
export function CyberInput({
  value,
  onChange,
  onBlur,
  placeholder,
  className = "",
  mono = false,
  type = "text",
  name,
  id,
  ...rest
}: {
  value: string | number;
  onChange: (v: string) => void;
  onBlur?: (v: string) => void;
  placeholder?: string;
  className?: string;
  mono?: boolean;
  type?: string;
  name?: string;
  id?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur">) {
  const [localValue, setLocalValue] = useState(value);

  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setLocalValue(e.target.value);
    onChange(e.target.value);
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const nativeValue = e.target.value;
    if (nativeValue !== value) {
      onChange(nativeValue);
    }
    if (onBlur) onBlur(nativeValue);
  };

  return (
    <input
      type={type}
      name={name}
      id={id}
      value={localValue}
      onChange={handleChange}
      onBlur={handleBlur}
      placeholder={placeholder}
      className={`w-full bg-transparent text-sm text-white outline-none placeholder:text-white/20 ${
        mono ? "mono" : ""
      } ${className}`}
      {...rest}
    />
  );
}

export function CyberTextarea({
  value,
  onChange,
  onBlur,
  placeholder,
  rows = 4,
  mono = false,
  className = "",
  "aria-label": ariaLabel,
  id,
  name,
}: {
  value: string;
  onChange: (v: string) => void;
  onBlur?: (v: string) => void;
  placeholder?: string;
  rows?: number;
  mono?: boolean;
  className?: string;
  "aria-label"?: string;
  id?: string;
  name?: string;
}) {
  const [localValue, setLocalValue] = useState(value);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setLocalValue(e.target.value);
    onChange(e.target.value);
  };

  const handleBlur = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    const nativeValue = e.target.value;
    if (nativeValue !== value) {
      onChange(nativeValue);
    }
    if (onBlur) onBlur(nativeValue);
  };

  return (
    <textarea
      ref={textareaRef}
      id={id}
      name={name}
      value={localValue}
      onChange={handleChange}
      onBlur={handleBlur}
      placeholder={placeholder}
      rows={rows}
      aria-label={ariaLabel}
      className={`cyber-scroll w-full resize-y bg-transparent text-sm text-white outline-none placeholder:text-white/20 ${
        mono ? "mono" : ""
      } ${className}`}
    />
  );
}

export function CyberSelect({
  value,
  onChange,
  options,
  mono = false,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  mono?: boolean;
}) {
  return (
    <div className="relative">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full cursor-pointer appearance-none rounded-sm border border-white/10 bg-[#111114] p-2.5 text-sm text-white outline-none focus:border-[var(--accent-cyan)] ${
          mono ? "mono" : ""
        }`}
      >
        {options.map((opt) => (
          <option key={opt} value={opt} className="bg-black text-white">
            {opt}
          </option>
        ))}
      </select>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="var(--accent-cyan)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </div>
  );
}

export function TrashButton({ onClick }: { onClick: () => void }) {
  const { t } = useLanguage();
  return (
    <button
      onClick={onClick}
      title={t("create.common.delete")}
      className="absolute right-4 top-4 text-white/30 transition-colors hover:text-[var(--accent-red)]"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 6h18" />
        <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
        <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
      </svg>
    </button>
  );
}

export function AddButton({
  onClick,
  label,
}: {
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className="btn-ghost mt-4 flex w-full items-center justify-center gap-2 px-6 py-3 text-xs font-bold uppercase tracking-widest md:w-auto"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M5 12h14" />
        <path d="M12 5v14" />
      </svg>
      {label}
    </button>
  );
}

export function ProviderApiKeyRow({
  entry,
  onChange,
}: {
  entry: EvaluationModelEntry;
  onChange: (patch: Partial<EvaluationModelEntry>) => void;
}) {
  const providerOptions = useProviderOptions();
  const providerModels = useProviderModelIds();

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
      <div className="flex flex-col gap-1">
        <span className="mono text-[10px] uppercase text-white/40">Provider</span>
        <select
          value={entry.provider}
          onChange={(e) => {
            const newProvider = e.target.value as EvaluationModelEntry["provider"];
            const newModelName = newProvider ? providerModels[newProvider]?.[0] || "" : "";
            onChange({ provider: newProvider, modelName: newModelName });
          }}
          className="w-full rounded-sm border border-white/10 bg-[#111114] p-2.5 text-sm text-white outline-none focus:border-[var(--accent-cyan)]"
        >
          {providerOptions.map((p) => (
            <option key={p.value} value={p.value} className="bg-[#111114] text-white">
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <span className="mono text-[10px] uppercase text-white/40">Model Name</span>
        <CyberSelect
          value={entry.modelName}
          onChange={(v) => onChange({ modelName: v })}
          options={entry.provider ? providerModels[entry.provider] || [] : []}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`api-key-${entry.id}`} className="mono text-[10px] uppercase text-white/40">API Key</label>
        <CyberInput
          id={`api-key-${entry.id}`}
          name={`api-key-${entry.id}`}
          type="password"
          value={entry.apiKey}
          onChange={(v) => onChange({ apiKey: v })}
          onBlur={(v) => onChange({ apiKey: v })}
          placeholder="sk-..."
        />
      </div>
    </div>
  );
}
