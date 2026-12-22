"use client";

import { useEffect, useState } from "react";
import { Link, Database, FolderOpen, Lock, Sparkles, ShieldAlert, CheckCircle2, Send } from "lucide-react";
import { toast } from "sonner";
import { useCreateRag } from "@/context/CreateRagContext";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { ragService } from "@/services/ragService";
import { Field, InputGroup, CyberInput, CyberTextarea } from "./FormPrimitives";

export function Neo4jCredsFields() {
  const { form, setForm } = useCreateRag();
  const { user } = useAuth();
  const { t } = useLanguage();

  const storageTier = form.storageTier || "byodb";
  const [capacity, setCapacity] = useState<{
    available: boolean;
    waitlistRequired: boolean;
    usagePercent: number;
    global: { usedBytes: number; maxBytes: number; activeRags: number; waitlistCount: number };
    userQuota: { usedBytes: number; maxBytes: number; usedRags: number; maxRags: number };
  } | null>(null);
  const [waitlistEmail, setWaitlistEmail] = useState(user?.email || "");
  const [waitlistUseCase, setWaitlistUseCase] = useState("");
  const [submittingWaitlist, setSubmittingWaitlist] = useState(false);
  const [waitlistJoined, setWaitlistJoined] = useState(false);

  useEffect(() => {
    let mounted = true;
    ragService
      .getCommunityCapacity()
      .then((res) => {
        if (mounted) setCapacity(res);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (user?.email && !waitlistEmail) {
      setWaitlistEmail(user.email);
    }
  }, [user?.email, waitlistEmail]);

  async function handleJoinWaitlist() {
    if (!waitlistEmail.trim()) {
      toast.error("Ingresa tu correo electrónico para unirte a la lista de espera.");
      return;
    }
    setSubmittingWaitlist(true);
    try {
      const res = await ragService.joinCommunityWaitlist({
        email: waitlistEmail.trim(),
        desiredRagName: form.name || undefined,
        useCase: waitlistUseCase.trim() || undefined,
      });
      setWaitlistJoined(true);
      toast.success("Registrado en Waitlist", { description: res.message });
    } catch (err) {
      toast.error("No se pudo registrar en la lista de espera", {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmittingWaitlist(false);
    }
  }

  const maxUserMb = Math.round((capacity?.userQuota?.maxBytes || 60 * 1024 * 1024) / (1024 * 1024));
  const usedUserMb = ((capacity?.userQuota?.usedBytes || 0) / (1024 * 1024)).toFixed(1);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {/* Selector: Solertis Community (Gratis, Auto-hospedado) vs Tu propia instancia AuraDB (BYODB) */}
      <div className="flex flex-col gap-3">
        <span className="mono text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--accent-cyan)]">
          Modo de Alojamiento Neo4j
        </span>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() =>
              setForm((f) => ({
                ...f,
                storageTier: "render_community",
                pricingModel: "free",
                pricePerCall: 0,
              }))
            }
            className={`flex flex-col gap-1.5 rounded-lg border p-4 text-left transition-all ${
              storageTier === "render_community"
                ? "border-emerald-400 bg-emerald-400/10 shadow-[0_0_12px_rgba(52,211,153,0.18)]"
                : "border-white/10 bg-white/5 hover:border-white/20"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs font-bold text-white">
                <Sparkles className="h-4 w-4 text-emerald-400" />
                Solertis Community
              </span>
              <span className="mono rounded-sm border border-emerald-400/40 bg-emerald-400/15 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                GRATIS
              </span>
            </div>
            <p className="text-[10px] leading-relaxed text-white/50">
              Instancia Neo4j auto-hospedada directamente en Solertis con aislamiento lógico estricto (hasta {maxUserMb} MB gratis, sin crear cuenta en Neo4j).
            </p>
          </button>

          <button
            type="button"
            onClick={() => setForm((f) => ({ ...f, storageTier: "byodb" }))}
            className={`flex flex-col gap-1.5 rounded-lg border p-4 text-left transition-all ${
              storageTier === "byodb"
                ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 shadow-[0_0_12px_var(--accent-cyan)]/20"
                : "border-white/10 bg-white/5 hover:border-white/20"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs font-bold text-white">
                <Database className="h-4 w-4 text-[var(--accent-cyan)]" />
                Tu Propia Instancia (AuraDB / Bolt)
              </span>
              <span className="mono rounded-sm border border-white/15 bg-white/5 px-1.5 py-0.5 text-[9px] text-white/60">
                BYODB
              </span>
            </div>
            <p className="text-[10px] leading-relaxed text-white/50">
              Conecta tu propia base Neo4j AuraDB (Free o Pro) o servidor propio con control total y opción de monetizar consultas.
            </p>
          </button>
        </div>
      </div>

      {storageTier === "render_community" ? (
        <div className="rounded-sm border border-emerald-400/25 bg-[#09110e]/80 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="mono text-xs font-bold uppercase tracking-wider text-emerald-300">
              Clúster Comunitario Gestionado por Solertis
            </span>
            {capacity && (
              <span className="mono text-[10px] text-white/60">
                Capacidad global: {capacity.usagePercent}% · Tu cuota: {usedUserMb} / {maxUserMb} MB ({capacity.userQuota.usedRags}/{capacity.userQuota.maxRags} RAGs)
              </span>
            )}
          </div>

          {capacity && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full transition-all ${
                  capacity.waitlistRequired ? "bg-amber-400" : "bg-emerald-400"
                }`}
                style={{ width: `${Math.min(100, Math.max(4, capacity.usagePercent))}%` }}
              />
            </div>
          )}

          {capacity?.waitlistRequired ? (
            <div className="space-y-4 rounded-sm border border-amber-400/40 bg-amber-500/10 p-4">
              <div className="flex items-start gap-3">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
                <div className="space-y-1">
                  <p className="text-xs font-bold text-amber-200">
                    Capacidad Comunitaria al Límite Seguro (Freno Preventivo 85% Activo)
                  </p>
                  <p className="text-[11px] leading-relaxed text-amber-100/75">
                    Para garantizar baja latencia a los nodos ya publicados, las nuevas altas en la capa compartida están en pausa temporal. Únete a la lista de espera prioritaria o selecciona arriba &quot;Tu Propia Instancia (AuraDB)&quot; para desplegar hoy mismo gratis.
                  </p>
                </div>
              </div>

              {waitlistJoined ? (
                <div className="flex items-center gap-2 mono text-xs text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>¡Registrado en la lista de espera! Te avisaremos apenas se habilite tu cupo.</span>
                </div>
              ) : (
                <div className="space-y-3 pt-1">
                  <InputGroup className="p-2.5">
                    <CyberInput
                      type="email"
                      value={waitlistEmail}
                      onChange={setWaitlistEmail}
                      placeholder="tu@email.com"
                      mono
                      className="text-xs"
                    />
                  </InputGroup>
                  <InputGroup className="p-2.5">
                    <CyberTextarea
                      value={waitlistUseCase}
                      onChange={setWaitlistUseCase}
                      placeholder="¿Sobre qué temática será tu RAG gratuito? (opcional)"
                      rows={2}
                      className="text-xs"
                    />
                  </InputGroup>
                  <button
                    type="button"
                    disabled={submittingWaitlist}
                    onClick={handleJoinWaitlist}
                    className="mono inline-flex items-center gap-2 rounded-sm border border-amber-400 bg-amber-400/20 px-4 py-2 text-xs font-bold uppercase tracking-wider text-amber-200 transition-all hover:bg-amber-400 hover:text-black disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {submittingWaitlist ? "Registrando..." : "Unirme a la Waitlist"}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <p className="mono text-[11px] leading-relaxed text-white/65">
              No necesitas configurar URL ni credenciales de Neo4j: Solertis aislará tu subgrafo automáticamente por <code className="text-emerald-300">rag_id</code>. Para las consultas de chat en nodos comunitarios gratuitos se emplea modelo BYOK (tu API Key de creador o la del consumidor).
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-8">
          {/* Neo4j URL */}
          <Field label={t("create.creds.neo4jUrl")} icon={Link}>
            <InputGroup className="flex items-center gap-3">
              <Database className="h-5 w-5 opacity-70 text-[var(--accent-cyan)]" />
              <CyberInput
                type="text"
                value={form.neo4jUrl}
                onChange={(v) => setForm((f) => ({ ...f, neo4jUrl: v }))}
                placeholder="neo4j+s://[ID].databases.neo4j.io"
                mono
                className="text-sm"
                required
              />
            </InputGroup>
            <span className="mono mt-2 block text-[9px] text-white/30">
              {t("create.creds.neo4jUrlHint")}
            </span>
          </Field>

          {/* Neo4j Database Name */}
          <Field label={t("create.creds.neo4jDatabase")} icon={FolderOpen}>
            <InputGroup className="flex items-center gap-3">
              <FolderOpen className="h-5 w-5 opacity-70 text-[var(--accent-cyan)]" />
              <CyberInput
                type="text"
                value={form.neo4jDatabase}
                onChange={(v) => setForm((f) => ({ ...f, neo4jDatabase: v }))}
                placeholder="neo4j"
                mono
                className="text-sm"
                required
              />
            </InputGroup>
            <span className="mono mt-2 block text-[9px] text-white/30">
              {t("create.creds.neo4jDbHint")}
            </span>
          </Field>

          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            {/* Neo4j Username */}
            <Field label={t("create.creds.neo4jUser")} icon={Database}>
              <InputGroup className="flex items-center gap-3">
                <Database className="h-5 w-5 opacity-70 text-[var(--accent-cyan)]" />
                <CyberInput
                  type="text"
                  value={form.neo4jUser}
                  onChange={(v) => setForm((f) => ({ ...f, neo4jUser: v }))}
                  placeholder="neo4j"
                  mono
                  className="text-sm"
                  required
                />
              </InputGroup>
            </Field>

            {/* Neo4j Password */}
            <Field label={t("create.creds.neo4jPassword")} icon={Lock}>
              <InputGroup className="flex items-center gap-3">
                <Lock className="h-5 w-5 opacity-70 text-[var(--accent-cyan)]" />
                <CyberInput
                  type="password"
                  value={form.neo4jPassword}
                  onChange={(v) => setForm((f) => ({ ...f, neo4jPassword: v }))}
                  placeholder="••••••••"
                  mono
                  className="text-sm"
                  required
                />
              </InputGroup>
            </Field>
          </div>
        </div>
      )}
    </div>
  );
}
