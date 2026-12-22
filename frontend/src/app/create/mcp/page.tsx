"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { apiRequest } from "@/services/apiClient";
import { ChevronLeft, Loader2, CheckCircle, AlertTriangle, Globe } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

export default function CreateMcpPage() {
  const { user, loading: authLoading } = useAuth();
  const router = useRouter();
  const { t } = useLanguage();
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ success: boolean; id?: string; error?: string; details?: string[] } | null>(null);

  const [form, setForm] = useState({
    title: "",
    description: "",
    toolName: "",
    toolDescription: "",
    endpointUrl: "",
    inputSchema: JSON.stringify(
      { type: "object", properties: { query: { type: "string", description: "Query string" } }, required: ["query"] },
      null,
      2
    ),
    outputSchema: "",
    timeoutMs: 30000,
    pricePerCallCents: 0,
    visibility: "public" as "public" | "private",
    tags: "",
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSubmitting(true);
    setResult(null);

    try {
      let inputSchema;
      try {
        inputSchema = JSON.parse(form.inputSchema);
      } catch {
        setResult({ success: false, error: t("create.mcp.errorInvalidInputSchema") });
        setSubmitting(false);
        return;
      }

      let outputSchema = null;
      if (form.outputSchema.trim()) {
        try {
          outputSchema = JSON.parse(form.outputSchema);
        } catch {
          setResult({ success: false, error: t("create.mcp.errorInvalidOutputSchema") });
          setSubmitting(false);
          return;
        }
      }

      const res = await apiRequest<{ data: { id: string } }>("/mcp", {
        method: "POST",
        body: {
          title: form.title,
          description: form.description,
          toolName: form.toolName,
          toolDescription: form.toolDescription,
          runtime: "external-http",
          endpointUrl: form.endpointUrl,
          inputSchema,
          outputSchema,
          timeoutMs: form.timeoutMs,
          pricePerCallCents: form.pricePerCallCents,
          visibility: form.visibility,
          tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
        },
      });

      setResult({ success: true, id: res.data.id });
    } catch (err: any) {
      setResult({ success: false, error: err.message, details: err.details });
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (!authLoading && !user) {
      router.push("/");
    }
  }, [user, authLoading, router]);

  if (authLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-black">
        <div className="h-8 w-8 animate-pulse rounded-full bg-white/10" />
      </div>
    );
  }

  if (result?.success) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-black px-6">
        <CheckCircle className="mb-4 h-12 w-12 text-green-400" />
        <h1 className="mono text-2xl font-bold text-white">{t("create.mcp.success.title")}</h1>
        <p className="mt-2 text-sm text-white/40">{t("create.mcp.success.desc")}</p>
        <div className="mt-8 flex gap-4">
          <button
            onClick={() => router.push(`/mcp/${result.id}`)}
            className="mono rounded-lg bg-[var(--accent-cyan)]/10 px-6 py-3 text-sm font-bold uppercase tracking-wider text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20"
          >
            {t("create.mcp.success.view")}
          </button>
          <button
            onClick={() => router.push("/create")}
            className="mono rounded-lg border border-white/10 px-6 py-3 text-sm font-bold uppercase tracking-wider text-white/50 transition-colors hover:border-white/20"
          >
            {t("create.mcp.success.createAnother")}
          </button>
        </div>
      </div>
    );
  }

  const update = (field: string, value: any) => setForm((f) => ({ ...f, [field]: value }));

  return (
    <div className="min-h-screen bg-black px-6 py-16">
      <div className="mx-auto max-w-2xl">
        <button
          onClick={() => router.push("/create")}
          className="mono mb-8 flex items-center gap-2 text-xs uppercase tracking-widest text-white/30 hover:text-white/60"
        >
          <ChevronLeft className="h-3 w-3" /> {t("create.mcp.back")}
        </button>

        <h1 className="mono mb-2 text-2xl font-bold uppercase tracking-widest text-white">
          {t("create.mcp.title")}
        </h1>
        <p className="text-xs text-slate-400 mb-8">
          {t("create.mcp.subtitle")}
        </p>

        <form onSubmit={handleSubmit} className="space-y-6">
          <Field label={t("create.mcp.fieldTitle")} required>
            <input
              value={form.title}
              onChange={(e) => update("title", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-sm text-white/80 outline-none focus:border-[var(--accent-cyan)]/50 font-mono"
              placeholder={t("create.mcp.placeholder.name")}
              required
            />
          </Field>

          <Field label={t("create.mcp.fieldDescription")} required>
            <textarea
              value={form.description}
              onChange={(e) => update("description", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-sm text-white/80 outline-none focus:border-[var(--accent-cyan)]/50 font-mono"
              rows={2}
              placeholder={t("create.mcp.placeholder.descriptionShort")}
              required
            />
          </Field>

          <Field label={t("create.mcp.fieldToolName")} required>
            <input
              value={form.toolName}
              onChange={(e) => update("toolName", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-sm text-white/80 outline-none focus:border-[var(--accent-cyan)]/50 font-mono"
              placeholder={t("create.mcp.placeholder.functionId")}
              required
            />
          </Field>

          <Field label={t("create.mcp.fieldToolDescription")} required>
            <textarea
              value={form.toolDescription}
              onChange={(e) => update("toolDescription", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-sm text-white/80 outline-none focus:border-[var(--accent-cyan)]/50 font-mono"
              rows={2}
              placeholder={t("create.mcp.placeholder.descriptionLong")}
              required
            />
          </Field>

          <Field label={t("create.mcp.fieldEndpointUrl")} required>
            <div className="relative">
              <Globe className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cyan-400" />
              <input
                value={form.endpointUrl}
                onChange={(e) => update("endpointUrl", e.target.value)}
                className="w-full pl-9 pr-4 py-3 rounded-lg border border-white/10 bg-black/30 text-sm text-white/80 outline-none focus:border-[var(--accent-cyan)]/50 font-mono"
                placeholder={t("create.mcp.placeholder.serverUrl")}
                required
              />
            </div>
          </Field>

          <Field label={t("create.mcp.fieldInputSchema")} required>
            <textarea
              value={form.inputSchema}
              onChange={(e) => update("inputSchema", e.target.value)}
              className="mono w-full rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-xs text-white/80 outline-none focus:border-[var(--accent-cyan)]/50"
              rows={6}
              required
            />
          </Field>

          <Field label={t("create.mcp.fieldOutputSchema")}>
            <textarea
              value={form.outputSchema}
              onChange={(e) => update("outputSchema", e.target.value)}
              className="mono w-full rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-xs text-white/80 outline-none focus:border-[var(--accent-cyan)]/50"
              rows={3}
              placeholder={t("create.mcp.placeholder.jsonSchema")}
            />
          </Field>

          <Field label={t("create.mcp.fieldTimeout")}>
            <input
              type="number"
              value={form.timeoutMs}
              onChange={(e) => update("timeoutMs", Math.min(parseInt(e.target.value) || 30000, 30000))}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-sm text-white/80 outline-none focus:border-[var(--accent-cyan)]/50 font-mono"
              min={1000}
              max={30000}
            />
          </Field>

          <Field label={t("create.mcp.fieldVisibility")}>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => update("visibility", "public")}
                className={`flex-1 rounded-lg border px-4 py-3 text-sm font-medium transition-colors ${
                  form.visibility === "public"
                    ? "border-green-400/30 bg-green-400/10 text-green-400"
                    : "border-white/10 text-white/40 hover:border-white/20"
                }`}
              >
                {t("create.mcp.visibilityPublic")}
              </button>
              <button
                type="button"
                onClick={() => update("visibility", "private")}
                className={`flex-1 rounded-lg border px-4 py-3 text-sm font-medium transition-colors ${
                  form.visibility === "private"
                    ? "border-yellow-400/30 bg-yellow-400/10 text-yellow-400"
                    : "border-white/10 text-white/40 hover:border-white/20"
                }`}
              >
                {t("create.mcp.visibilityPrivate")}
              </button>
            </div>
          </Field>

          <Field label={t("create.mcp.fieldTags")}>
            <input
              value={form.tags}
              onChange={(e) => update("tags", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-4 py-3 text-sm text-white/80 outline-none focus:border-[var(--accent-cyan)]/50 font-mono"
              placeholder={t("create.mcp.placeholder.tags")}
            />
          </Field>

          {result?.success === false && (
            <div className="rounded-lg border border-red-400/20 bg-red-400/5 p-4">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-red-400" />
                <p className="text-sm text-red-400">{result.error}</p>
              </div>
              {result.details && result.details.length > 0 && (
                <ul className="mt-2 list-inside list-disc text-xs text-red-400/70">
                  {result.details.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mono w-full rounded-lg bg-[var(--accent-cyan)]/10 px-6 py-4 text-sm font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20 disabled:opacity-50"
          >
            {submitting ? (
              <span className="flex items-center justify-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> {t("create.mcp.indexing")}
              </span>
            ) : (
              t("create.mcp.submit")
            )}
          </button>
        </form>
      </div>
    </div>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="mono mb-2 block text-[11px] font-bold uppercase tracking-widest text-white/40">
        {label}
        {required && <span className="ml-1 text-red-400">*</span>}
      </label>
      {children}
    </div>
  );
}
