"use client";

import React, { createContext, useContext, useState, useCallback, useEffect, type Dispatch, type SetStateAction } from "react";
import { DEFAULT_FORM, WIZARD_STEPS, type CreateRagForm } from "@/data/create-rag";

const STORAGE_KEY = "solertis.create_form";
const STEP_STORAGE_KEY = "solertis.create_step";

function isNonEmptySecret(value: unknown): boolean {
  if (typeof value === "string") return value.length > 0;
  return value !== undefined && value !== null;
}

function hasLegacySecrets(raw: Record<string, unknown>): boolean {
  if (isNonEmptySecret(raw.neo4jPassword)) return true;
  if (isNonEmptySecret(raw.pineconeApiKey)) return true;

  for (const key of ["inferenceModel", "ingestionModel", "embeddingModel", "judgeModel"] as const) {
    const modelCfg = raw[key];
    if (modelCfg && typeof modelCfg === "object" && isNonEmptySecret((modelCfg as Record<string, unknown>).apiKey)) {
      return true;
    }
  }

  if (Array.isArray(raw.evaluationModels)) {
    if (raw.evaluationModels.some((m) => m && typeof m === "object" && isNonEmptySecret((m as Record<string, unknown>).apiKey))) {
      return true;
    }
  }

  if (Array.isArray(raw.sqlSources)) {
    if (
      raw.sqlSources.some(
        (s) =>
          s &&
          typeof s === "object" &&
          (isNonEmptySecret((s as Record<string, unknown>).password) ||
            Object.prototype.hasOwnProperty.call(s, "connectionString")),
      )
    ) {
      return true;
    }
  }

  if (Array.isArray(raw.tools)) {
    if (raw.tools.some((t) => t && typeof t === "object" && isNonEmptySecret((t as Record<string, unknown>).headers))) {
      return true;
    }
  }

  return false;
}

/**
 * Elimina todo secreto y contenido pesado de PDFs antes de persistir el borrador
 * del wizard en localStorage (D04 Opción A: cero secretos en Web Storage).
 */
export function stripSecretsFromCreateForm(form: CreateRagForm): CreateRagForm {
  const staticSources = Array.isArray(form.staticSources)
    ? form.staticSources.map((s) => {
        if (!s || typeof s !== "object") return s;
        // Fase 2: excluir `staticSources[].content` (texto íntegro del PDF, ~MBs)
        // del borrador en localStorage para evitar QuotaExceededError y jank de stringify.
        const { content: _content, ...srcRest } = s;
        return srcRest;
      })
    : [];

  const sqlSources = Array.isArray(form.sqlSources)
    ? form.sqlSources.map((s) => {
        if (!s || typeof s !== "object") return s;
        const { connectionString: _legacyConn, ...sqlRest } = s as CreateRagForm["sqlSources"][number] & {
          connectionString?: unknown;
        };
        return { ...sqlRest, password: "" };
      })
    : [];

  const tools = Array.isArray(form.tools)
    ? form.tools.map((t) => {
        if (!t || typeof t !== "object") return t;
        return { ...t, headers: "" };
      })
    : [];

  const evaluationModels = Array.isArray(form.evaluationModels)
    ? form.evaluationModels.map((m) => {
        if (!m || typeof m !== "object") return m;
        return { ...m, apiKey: "" };
      })
    : [];

  return {
    ...form,
    neo4jPassword: "",
    pineconeApiKey: "",
    inferenceModel: {
      ...(form.inferenceModel ?? DEFAULT_FORM.inferenceModel),
      apiKey: "",
    },
    ingestionModel: {
      ...(form.ingestionModel ?? DEFAULT_FORM.ingestionModel),
      apiKey: "",
    },
    embeddingModel: {
      ...(form.embeddingModel ?? DEFAULT_FORM.embeddingModel),
      apiKey: "",
    },
    judgeModel: {
      ...(form.judgeModel ?? DEFAULT_FORM.judgeModel),
      apiKey: "",
    },
    evaluationModels,
    staticSources,
    sqlSources,
    tools,
  };
}

function loadDraft(): CreateRagForm {
  if (typeof window === "undefined") return DEFAULT_FORM;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const hadLegacySecrets = hasLegacySecrets(parsed as Record<string, unknown>);
        const sanitized = stripSecretsFromCreateForm({ ...DEFAULT_FORM, ...parsed });
        if (hadLegacySecrets) {
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
          } catch {}
        }
        return sanitized;
      }
    }
  } catch {}
  return DEFAULT_FORM;
}

function saveDraft(form: CreateRagForm) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stripSecretsFromCreateForm(form)));
  } catch {}
}

function clearDraft() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

interface CreateRagContextType {
  form: CreateRagForm;
  setForm: Dispatch<SetStateAction<CreateRagForm>>;
  step: number;
  next: () => void;
  back: () => void;
  goToStep: (id: number) => void;
  totalSteps: number;
  resetDraft: () => void;
}

const CreateRagContext = createContext<CreateRagContextType | null>(null);

export function CreateRagProvider({ children }: { children: React.ReactNode }) {
  const [step, setStep] = useState(() => {
    if (typeof window === "undefined") return 1;
    try {
      const saved = localStorage.getItem(STEP_STORAGE_KEY);
      return saved ? Math.min(Math.max(Number(saved), 1), WIZARD_STEPS.length) : 1;
    } catch { return 1; }
  });
  const [form, setForm] = useState<CreateRagForm>(loadDraft);

  useEffect(() => { saveDraft(form); }, [form]);
  useEffect(() => { localStorage.setItem(STEP_STORAGE_KEY, String(step)); }, [step]);

  const next = useCallback(() => {
    setStep((s) => Math.min(s + 1, WIZARD_STEPS.length));
  }, []);

  const back = useCallback(() => {
    setStep((s) => Math.max(s - 1, 1));
  }, []);

  const goToStep = useCallback((id: number) => {
    setStep(Math.min(Math.max(id, 1), WIZARD_STEPS.length));
  }, []);

  const resetDraft = useCallback(() => {
    clearDraft();
    localStorage.removeItem(STEP_STORAGE_KEY);
    setForm(DEFAULT_FORM);
    setStep(1);
  }, []);

  return (
    <CreateRagContext.Provider value={{ form, setForm, step, next, back, goToStep, totalSteps: WIZARD_STEPS.length, resetDraft }}>
      {children}
    </CreateRagContext.Provider>
  );
}

export function useCreateRag() {
  const ctx = useContext(CreateRagContext);
  if (!ctx) {
    throw new Error("useCreateRag must be used within a CreateRagProvider");
  }
  return ctx;
}
