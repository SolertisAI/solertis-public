"use client";

import * as React from "react";
import { Label } from "@/components/ui/label";

export interface FieldProps {
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}

export function Field({
  label,
  error,
  hint,
  required,
  children,
}: FieldProps) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <Label className="mono text-[9px] uppercase tracking-widest text-white/50">
          {label} {required && <span className="text-[var(--accent-red)]">*</span>}
        </Label>
        {hint && (
          <span className="mono text-[8px] uppercase tracking-widest text-white/30">
            {hint}
          </span>
        )}
      </div>
      {children}
      {error && (
        <p className="mono mt-1 text-[10px] text-[var(--accent-red)]">{error}</p>
      )}
    </div>
  );
}

interface InputWithIconProps {
  icon: any;
  children: React.ReactNode;
}

export function InputWithIcon({
  icon: Icon,
  children,
}: InputWithIconProps) {
  return (
    <div className="relative">
      <Icon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/30" />
      {children}
    </div>
  );
}
