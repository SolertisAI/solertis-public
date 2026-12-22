/**
 * Model Registry — single source of truth for LLM provider/model data.
 *
 * At runtime the frontend fetches `GET /api/models/registry` from the backend.
 * Falls back to localStorage cache, then static fallback, with exponential retry.
 *
 * Usage:
 *   import { getProviderOptions, getProviderModelIds, loadRegistry } from "@/data/modelRegistry";
 *
 *   // Call once on app boot
 *   loadRegistry();
 *
 *   // Components call getProviderOptions() on render
 *   const providers = getProviderOptions();
 */

import { API_BASE_URL } from "@/services/apiClient";

// ── Types ──────────────────────────────────────────────────────────────────────

export interface RegistryProvider {
  value: string;
  label: string;
}

export interface RegistryModelEntry {
  id: string;
  displayName: string;
  capabilities: string[];
  deprecated: boolean;
  dimensions?: number | null;
}

export interface RegistryResponse {
  providers: RegistryProvider[];
  models: Record<string, RegistryModelEntry[]>;
  embeddingModels: Record<string, RegistryModelEntry[]>;
}

// ── Fallback (static) data ─────────────────────────────────────────────────────
// Used when both the backend AND localStorage are unreachable.

const FALLBACK_REGISTRY: RegistryResponse = {
  providers: [
    { value: "deepseek", label: "DeepSeek" },
    { value: "chatgpt", label: "ChatGPT" },
    { value: "claude", label: "Claude" },
    { value: "gemini", label: "Gemini" },
    { value: "edge-ai", label: "Edge AI (WASM / WebGPU)" },
  ],
  models: {
    deepseek: [
      { id: "deepseek-chat", displayName: "DeepSeek Chat", capabilities: ["chat", "evaluation"], deprecated: false },
      { id: "deepseek-reasoner", displayName: "DeepSeek Reasoner", capabilities: ["chat", "evaluation"], deprecated: false },
    ],
    chatgpt: [
      { id: "gpt-4o", displayName: "GPT-4o", capabilities: ["chat", "evaluation"], deprecated: false },
      { id: "gpt-4o-mini", displayName: "GPT-4o Mini", capabilities: ["chat", "evaluation"], deprecated: false },
      { id: "gpt-3.5-turbo", displayName: "GPT-3.5 Turbo", capabilities: ["chat", "evaluation"], deprecated: false },
    ],
    claude: [
      { id: "claude-3-5-sonnet-20241022", displayName: "Claude 3.5 Sonnet", capabilities: ["chat", "evaluation"], deprecated: false },
      { id: "claude-3-opus", displayName: "Claude 3 Opus", capabilities: ["chat", "evaluation"], deprecated: false },
      { id: "claude-3-haiku", displayName: "Claude 3 Haiku", capabilities: ["chat", "evaluation"], deprecated: false },
    ],
    gemini: [
      { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", capabilities: ["chat", "evaluation"], deprecated: false },
      { id: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash", capabilities: ["chat", "evaluation"], deprecated: false },
      { id: "gemini-2.0-flash", displayName: "Gemini 2.0 Flash", capabilities: ["chat", "evaluation"], deprecated: false },
    ],
    "edge-ai": [],
  },
  embeddingModels: {
    "edge-ai": [
      // Fase 1.1: modelo Edge único gratuito (384d). Los modelos retirados (bge/nomic)
      // se ocultan del catálogo/UI; el backend preserva la lectura de dimensiones históricas.
      { id: "edge-multilingual-e5-small", displayName: "Multilingual E5 Small (384d, ~90MB)", capabilities: ["embedding"], deprecated: false, dimensions: 384 },
    ],
    gemini: [
      { id: "gemini-embedding-001", displayName: "Gemini Embedding 001", capabilities: ["embedding"], deprecated: false, dimensions: 768 },
      { id: "text-embedding-004", displayName: "Text Embedding 004", capabilities: ["embedding"], deprecated: false, dimensions: 768 },
    ],
    chatgpt: [
      { id: "text-embedding-3-large", displayName: "Text Embedding 3 Large", capabilities: ["embedding"], deprecated: false, dimensions: 3072 },
      { id: "text-embedding-3-small", displayName: "Text Embedding 3 Small", capabilities: ["embedding"], deprecated: false, dimensions: 1536 },
    ],
  },
};

const LS_KEY = "solertis_model_registry";
const CACHE_TTL_MS = 5 * 60 * 1000;

// ── State ──────────────────────────────────────────────────────────────────────

let cachedRegistry: RegistryResponse | null = null;
let lastFetch = 0;
let isFallback = false;
let registryError: string | null = null;

// -- Derived-data cache --

let cachedProviderModelIds: Record<string, string[]> | null = null;
let cachedEmbeddingModelIds: Record<string, string[]> | null = null;

function invalidateCaches() {
  cachedProviderModelIds = null;
  cachedEmbeddingModelIds = null;
}

// -- Event system for React integration --

type Listener = () => void;
let listeners: Listener[] = [];

export function onRegistryChange(fn: Listener): () => void {
  listeners.push(fn);
  return () => { listeners = listeners.filter(l => l !== fn); };
}

function notifyListeners() {
  listeners.forEach(fn => fn());
}

// ── Internal helpers ───────────────────────────────────────────────────────────

function loadFromLocalStorage(): RegistryResponse | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed.timestamp && Date.now() - parsed.timestamp < 24 * 60 * 60 * 1000) {
      return parsed.data;
    }
    localStorage.removeItem(LS_KEY);
    return null;
  } catch {
    return null;
  }
}

function saveToLocalStorage(data: RegistryResponse): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ data, timestamp: Date.now() }));
  } catch { /* quota exceeded — ignore */ }
}

async function fetchWithRetry(url: string, retries = 3): Promise<Response> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (res.ok || res.status === 304) return res;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) return res;
    } catch { /* network error — retry */ }
    if (attempt < retries) {
      await new Promise(r => setTimeout(r, 1000 * Math.pow(2, attempt - 1)));
    }
  }
  throw new Error("Registry unreachable after retries");
}

// ── Public API ─────────────────────────────────────────────────────────────────

export function getRegistry(): RegistryResponse {
  return cachedRegistry ?? FALLBACK_REGISTRY;
}

export function isRegistryFallback(): boolean {
  return isFallback;
}

export function getRegistryError(): string | null {
  return registryError;
}

/**
 * Fetches the model registry from the backend with exponential retry.
 * Falls back to localStorage, then static fallback.
 */
export async function loadRegistry(): Promise<void> {
  const now = Date.now();
  if (cachedRegistry && !isFallback && now - lastFetch < CACHE_TTL_MS) return;

  // Try localStorage first
  if (!cachedRegistry) {
    const ls = loadFromLocalStorage();
    if (ls) {
      cachedRegistry = ls;
      lastFetch = now - CACHE_TTL_MS + 60000; // re-fetch in 1 min
    }
  }

  try {
    const url = `${API_BASE_URL}/models/registry`;
    const res = await fetchWithRetry(url);

    if (res.status === 304 || res.ok) {
      const data: RegistryResponse = res.ok ? await res.json() : (cachedRegistry ?? FALLBACK_REGISTRY);
      cachedRegistry = data;
      lastFetch = now;
      isFallback = false;
      registryError = null;
      invalidateCaches();
      notifyListeners();
      saveToLocalStorage(data);
    }
  } catch (err) {
    registryError = err instanceof Error ? err.message : "Error desconocido";
    isFallback = true;
    if (!cachedRegistry) {
      cachedRegistry = FALLBACK_REGISTRY;
    }
    console.warn("[ModelRegistry] Fallback activo:", registryError);
  }
}

// ── Derived data (functions — not constants) ───────────────────────────────────

export type RegistryProviderOption = { value: string; label: string };

export function getProviderOptions(): RegistryProviderOption[] {
  return getRegistry().providers;
}

export function getProviderModelIds(): Record<string, string[]> {
  if (cachedProviderModelIds) return cachedProviderModelIds;
  const reg = getRegistry();
  const out: Record<string, string[]> = {};
  for (const [provider, models] of Object.entries(reg.models)) {
    out[provider] = models.map(m => m.id);
  }
  cachedProviderModelIds = out;
  return out;
}

export function getEmbeddingModelIds(): Record<string, string[]> {
  if (cachedEmbeddingModelIds) return cachedEmbeddingModelIds;
  const reg = getRegistry();
  const out: Record<string, string[]> = {};
  for (const [provider, models] of Object.entries(reg.embeddingModels)) {
    out[provider] = models.map(m => m.id);
  }
  cachedEmbeddingModelIds = out;
  return out;
}

export function getEmbeddingProviders(): RegistryProviderOption[] {
  const reg = getRegistry();
  return reg.providers.filter(p => reg.embeddingModels[p.value]?.length > 0);
}

export function getProviderModels(provider: string): RegistryModelEntry[] {
  return getRegistry().models[provider] || [];
}

export function getEmbeddingModels(provider: string): RegistryModelEntry[] {
  return getRegistry().embeddingModels[provider] || [];
}

export function getModelById(provider: string, modelId: string): RegistryModelEntry | undefined {
  return getProviderModels(provider).find(m => m.id === modelId)
    ?? getEmbeddingModels(provider).find(m => m.id === modelId);
}
