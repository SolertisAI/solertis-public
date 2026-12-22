"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { apiRequest } from "@/services/apiClient";
import { ChevronLeft, Globe, DollarSign, Cpu, CheckCircle } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { McpCreatorStatsPanel } from "@/components/openrag/continuous-learning/McpCreatorStatsPanel";
import { McpVoteBadge } from "@/components/openrag/continuous-learning/McpVoteBadge";
import type { McpVoteSummary } from "@/types/api";

interface McpDetail {
  id: string;
  title: string;
  description: string;
  tool_name: string;
  tool_description: string;
  input_schema: any;
  output_schema: any;
  runtime: string;
  endpoint_url: string;
  timeout_ms: number;
  price_per_call_cents: number;
  creator_username: string;
  creator_id: string;
  visibility: string;
  tags: string[];
  total_calls: number;
  unique_users: number;
  avg_response_ms: number;
  created_at: string;
  updated_at: string;
  usage_stats: Array<{ status: string; duration_ms: number }>;
  votes?: McpVoteSummary | null;
}

export default function McpDetailPage() {
  const { t } = useLanguage();
  const { profile, isGuest, requestLoginFromGuest } = useAuth();
  const { requireAuth } = useGuestGuard();
  const params = useParams();
  const router = useRouter();
  const id = params?.id as string;
  const [tool, setTool] = useState<McpDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    (async () => {
      try {
        const res = await apiRequest<{ data: McpDetail }>(`/mcp/${id}`);
        setTool(res.data);
      } catch (e: any) {
        setError(e.message || t("mcp.loadErrorSingle"));
      } finally {
        setLoading(false);
      }
    })();
  }, [id]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-black">
        <div className="h-8 w-8 animate-pulse rounded-full bg-white/10" />
      </div>
    );
  }

  if (error || !tool) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-black gap-4">
        <p className="text-white/50">{error || t("mcp.notFound")}</p>
        <button
          onClick={() => router.push("/")}
          className="mono text-xs text-cyan-400 hover:underline flex items-center gap-1"
        >
          <ChevronLeft className="w-3 h-3" /> {t("mcp.backToCatalog")}
        </button>
      </div>
    );
  }

  const successRate =
    (tool.usage_stats || []).length > 0
      ? Math.round(
          ((tool.usage_stats || []).filter((s) => s.status === "success").length /
            tool.usage_stats.length) *
            100
        )
      : null;

  // URL pública del gateway Solertis: nunca exponer el endpoint_url interno del creador.
  const publicInvokeUrl = `https://solertis.dev/api/mcp/${tool.id}/invoke`;

  return (
    <div className="min-h-screen bg-black px-6 py-16">
      <div className="mx-auto max-w-4xl">
        <button
          onClick={() => router.push(isGuest ? "/?explore=1" : "/")}
          className="mono mb-8 flex items-center gap-2 text-xs uppercase tracking-widest text-white/30 hover:text-white/60"
        >
          <ChevronLeft className="h-3 w-3" /> {t("mcp.catalog")}
        </button>

        {isGuest && (
          <div className="mb-6 flex items-center justify-between border border-[var(--accent-amber)]/30 bg-[var(--accent-amber)]/5 px-4 py-3 rounded-sm">
            <span className="mono text-[10px] font-bold uppercase tracking-widest text-[var(--accent-amber)]">
              {t("guest.badge.readonly")}
            </span>
            <button
              onClick={() => requestLoginFromGuest()}
              className="mono border border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20"
            >
              {t("guest.loginButton")}
            </button>
          </div>
        )}

        <div className="mb-8">
          <div className="mb-4 flex items-center gap-3">
            <span className="mono rounded bg-cyan-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-cyan-400 border border-cyan-500/30">
              {t("mcp.externalServer")}
            </span>
            <span
              className={`mono rounded px-2 py-1 text-[10px] font-bold uppercase tracking-wider ${
                tool.visibility === "public"
                  ? "bg-green-400/10 text-green-400/70 border border-green-400/30"
                  : "bg-white/5 text-white/30"
              }`}
            >
              {tool.visibility === "public" ? t("mcp.visibility.public") : t("mcp.visibility.private")}
            </span>
          </div>

          <h1 className="mono text-3xl font-bold uppercase tracking-widest text-white flex items-center gap-3">
            <Cpu className="w-8 h-8 text-cyan-400" />
            {tool.title}
          </h1>
          <p className="mt-2 text-sm text-white/40 font-mono">{t("mcp.byUser")}{tool.creator_username}</p>

          <div className="mt-3">
            <McpVoteBadge summary={tool.votes ?? null} />
          </div>
        </div>

        <p className="mb-10 text-sm leading-relaxed text-white/60">{tool.description}</p>

        <div className="mb-10 grid gap-6 md:grid-cols-3">
          <StatCard
            label={t("mcp.pricePerCall")}
            value={
              tool.price_per_call_cents > 0
                ? `$${(tool.price_per_call_cents / 100).toFixed(2)} ${t("mcp.perCall")}`
                : t("mcp.free")
            }
          />
          <StatCard label={t("mcp.totalCalls")} value={String(tool.total_calls || 0)} />
          <StatCard label={t("mcp.successRate")} value={successRate != null ? `${successRate}%` : "—"} />
          <StatCard label={t("mcp.uniqueUsers")} value={String(tool.unique_users || 0)} />
          <StatCard label={t("mcp.avgResponseTime")} value={tool.avg_response_ms ? `${tool.avg_response_ms}ms` : "—"} />
          <StatCard label={t("mcp.maxTimeout")} value={`${tool.timeout_ms / 1000}s`} />
        </div>

        <div className="mb-10 space-y-6">
          <Section title={t("mcp.toolName")}>
            <code className="mono block rounded-lg border border-white/5 bg-white/[0.02] p-4 text-sm text-cyan-400 font-bold">
              {tool.tool_name}
            </code>
          </Section>

          <Section title={t("mcp.externalEndpoint")}>
            <div className="flex items-center gap-2 font-mono rounded-lg border border-cyan-500/20 bg-slate-950 p-4 text-sm text-cyan-300">
              <Globe className="w-4 h-4 text-cyan-400 shrink-0" />
              <span className="truncate">{publicInvokeUrl}</span>
            </div>
          </Section>

          <Section title={t("mcp.llmDescription")}>
            <p className="text-sm text-white/70 font-mono bg-white/[0.02] p-4 rounded-lg border border-white/5">
              {tool.tool_description}
            </p>
          </Section>

          <Section title={t("mcp.inputSchema")}>
            <pre className="mono max-h-64 overflow-auto rounded-lg border border-white/5 bg-white/[0.02] p-4 text-xs text-white/70">
              {JSON.stringify(tool.input_schema, null, 2)}
            </pre>
          </Section>

          {tool.output_schema && (
            <Section title={t("mcp.outputSchema")}>
              <pre className="mono max-h-64 overflow-auto rounded-lg border border-white/5 bg-white/[0.02] p-4 text-xs text-white/70">
                {JSON.stringify(tool.output_schema, null, 2)}
              </pre>
            </Section>
          )}

          {/* Estadísticas del creador (solo si es el propietario) */}
          <McpCreatorStatsPanel mcpId={tool.id} isCreator={profile?.id === tool.creator_id} />

          {/* Interactive API Gateway Tester */}
          <Section title="Probar / Consumir API Gateway">
            <ApiGatewayTester toolId={tool.id} inputSchema={tool.input_schema} pricePerCallCents={tool.price_per_call_cents} />
          </Section>

          {/* Code Snippets */}
          <Section title="Integración Programática">
            <ApiCodeSnippets toolId={tool.id} inputSchema={tool.input_schema} />
          </Section>
        </div>
      </div>
    </div>
  );
}

function ApiGatewayTester({ toolId, inputSchema, pricePerCallCents }: { toolId: string; inputSchema: any; pricePerCallCents: number }) {
  const { requireAuth } = useGuestGuard();
  const sampleObj: Record<string, any> = {};
  if (inputSchema && inputSchema.properties) {
    Object.keys(inputSchema.properties).forEach((k) => {
      const prop = inputSchema.properties[k];
      sampleObj[k] = prop.default !== undefined ? prop.default : prop.type === "number" || prop.type === "integer" ? 1 : prop.type === "boolean" ? true : `ejemplo_${k}`;
    });
  }
  const defaultText = JSON.stringify(Object.keys(sampleObj).length > 0 ? sampleObj : { query: "hola" }, null, 2);

  const [payloadText, setPayloadText] = useState(defaultText);
  const [executing, setExecuting] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const handleTest = async () => {
    if (!requireAuth("guest.reason.apiTester")) return;
    try {
      setExecuting(true);
      setError(null);
      setResult(null);

      let parsedPayload: any;
      try {
        parsedPayload = JSON.parse(payloadText);
      } catch (jsonErr) {
        throw new Error("El JSON ingresado no es válido.");
      }

      const res = await apiRequest<{ data: any; meta: any }>(`/mcp/${toolId}/invoke`, {
        method: "POST",
        body: parsedPayload,
      });

      setResult(res);
    } catch (err: any) {
      setError(err.message || "Fallo en la prueba del API Gateway.");
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="rounded-xl border border-cyan-500/20 bg-cyan-950/10 p-5 space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-cyan-400 font-mono font-semibold">Probador interactivo de endpoint API Gateway</p>
        <span className="mono text-[10px] font-bold text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded bg-emerald-950/40">
          {pricePerCallCents > 0 ? `$${(pricePerCallCents / 100).toFixed(2)} por llamada` : "Gratis"}
        </span>
      </div>

      <textarea
        value={payloadText}
        onChange={(e) => setPayloadText(e.target.value)}
        rows={6}
        className="mono w-full rounded-lg border border-white/10 bg-black/60 p-3 text-xs text-cyan-200 focus:border-cyan-500 focus:outline-none"
      />

      <div className="flex items-center gap-3">
        <button
          onClick={handleTest}
          disabled={executing}
          className="mono rounded-lg bg-cyan-500 px-4 py-2 text-xs font-bold uppercase tracking-wider text-black hover:bg-cyan-400 disabled:opacity-50 transition-colors"
        >
          {executing ? "Ejecutando API..." : "Ejecutar Consulta API"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-950/30 p-4 text-xs text-rose-300 font-mono">
          🚨 {error}
        </div>
      )}

      {result && (
        <div className="space-y-2">
          <div className="flex items-center gap-4 text-[10px] font-mono text-white/50">
            <span>Status: <strong className="text-emerald-400">200 OK</strong></span>
            <span>Latencia: <strong className="text-cyan-400">{result.meta?.duration_ms || 0}ms</strong></span>
            <span>Cobrado: <strong className="text-amber-400">${((result.meta?.charge_cents || 0) / 100).toFixed(2)}</strong></span>
          </div>
          <pre className="mono max-h-60 overflow-auto rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-4 text-xs text-emerald-300">
            {JSON.stringify(result.data, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

function ApiCodeSnippets({ toolId, inputSchema }: { toolId: string; inputSchema: any }) {
  const [tab, setTab] = useState<"curl" | "javascript" | "python">("curl");

  const sampleObj: Record<string, any> = {};
  if (inputSchema && inputSchema.properties) {
    Object.keys(inputSchema.properties).forEach((k) => {
      const prop = inputSchema.properties[k];
      sampleObj[k] = prop.default !== undefined ? prop.default : prop.type === "number" || prop.type === "integer" ? 1 : prop.type === "boolean" ? true : `ejemplo_${k}`;
    });
  }
  const sampleJson = JSON.stringify(Object.keys(sampleObj).length > 0 ? sampleObj : { query: "hola" });

  const curlSnippet = `curl -X POST "https://solertis.dev/api/mcp/${toolId}/invoke" \\
  -H "Authorization: Bearer YOUR_API_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '${sampleJson}'`;

  const jsSnippet = `const response = await fetch("https://solertis.dev/api/mcp/${toolId}/invoke", {
  method: "POST",
  headers: {
    "Authorization": "Bearer YOUR_API_TOKEN",
    "Content-Type": "application/json"
  },
  body: JSON.stringify(${sampleJson})
});
const data = await response.json();
console.log(data);`;

  const pythonSnippet = `import requests

url = "https://solertis.dev/api/mcp/${toolId}/invoke"
headers = {
    "Authorization": "Bearer YOUR_API_TOKEN",
    "Content-Type": "application/json"
}
payload = ${sampleJson}

response = requests.post(url, headers=headers, json=payload)
print(response.json())`;

  const activeSnippet = tab === "curl" ? curlSnippet : tab === "javascript" ? jsSnippet : pythonSnippet;

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5 space-y-3">
      <div className="flex gap-2 border-b border-white/5 pb-2">
        <button
          onClick={() => setTab("curl")}
          className={`mono px-3 py-1 text-xs font-bold rounded ${tab === "curl" ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30" : "text-white/40 hover:text-white/70"}`}
        >
          cURL
        </button>
        <button
          onClick={() => setTab("javascript")}
          className={`mono px-3 py-1 text-xs font-bold rounded ${tab === "javascript" ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30" : "text-white/40 hover:text-white/70"}`}
        >
          JavaScript
        </button>
        <button
          onClick={() => setTab("python")}
          className={`mono px-3 py-1 text-xs font-bold rounded ${tab === "python" ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30" : "text-white/40 hover:text-white/70"}`}
        >
          Python
        </button>
      </div>

      <pre className="mono max-h-60 overflow-auto rounded-lg border border-white/5 bg-black/60 p-4 text-xs text-cyan-300">
        {activeSnippet}
      </pre>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/5 bg-white/[0.02] p-4">
      <p className="mono text-[10px] uppercase tracking-widest text-white/30">{label}</p>
      <p className="mt-1 text-lg font-semibold text-white/80 font-mono">{value}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mono mb-2 text-[11px] font-bold uppercase tracking-widest text-white/40">{title}</h3>
      {children}
    </div>
  );
}
