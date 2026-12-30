"use client";

import { motion } from "framer-motion";
import { useState } from "react";
import {
  ArrowLeft, Send, Bot, Loader2, Star, Info, Coins, Eye, EyeOff,
  MessageSquare, Key, Plus, Terminal, AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { StarRating } from "./star-rating";
import type { RagNetwork } from "@/data/rags";
import { useChat } from "./chat/useChat";
import { ChatHistory } from "./chat/ChatHistory";
import { AboutNodeDialog } from "./AboutNodeDialog";
import { useProviderOptions, useProviderModelIds } from "@/hooks/useRegistry";
import { useGatewayKey } from "@/hooks/useGatewayKey";
import { useLanguage } from "@/context/LanguageContext";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";

type ConsumerTab = "chat" | "gateway";

const TABS: { id: ConsumerTab; icon: React.ReactNode; labelKey: string }[] = [
  { id: "chat", icon: <MessageSquare className="h-3.5 w-3.5" />, labelKey: "chat" },
  { id: "gateway", icon: <Key className="h-3.5 w-3.5" />, labelKey: "apiGateway" },
];

interface ChatViewProps {
  node: RagNetwork;
  onBack: () => void;
  onStarToggle?: (ragId: string, starred: boolean, newStars: number) => void;
}

export function ChatView({ node, onBack, onStarToggle }: ChatViewProps) {
  const { t } = useLanguage();
  const { isGuest } = useAuth();
  const { requireAuth } = useGuestGuard();
  const providerOptions = useProviderOptions();
  const providerModelIds = useProviderModelIds();
  const [activeTab, setActiveTab] = useState<ConsumerTab>("chat");
  const chat = useChat({ node, onStarToggle });
  const gateway = useGatewayKey(node.id);

  const latestEval = node.evaluationResults?.[0] ?? null;
  const [showConsumerKey, setShowConsumerKey] = useState(false);
  const [showAbout, setShowAbout] = useState(false);

  const ragId = node.id;
  const ragTitle = node.title || "";
  const ragSlug = ragTitle
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s_-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || `rag_${ragId.slice(0, 8)}`;
  const apiBaseUrl = typeof window !== "undefined"
    ? `${window.location.protocol}//${window.location.host}`
    : "https://your-domain.com";
  const mcpUrl = `${apiBaseUrl}/mcp/rags/${ragId}`;
  const mcpAddCmd = `cmd mcp add --transport http solertis-${ragSlug} ${mcpUrl}`;

  const agentPrompt = `Quiero que uses este RAG como servidor MCP nativo. No modifiques archivos ni configuraciones — solo ejecutá este comando en tu terminal:

${mcpAddCmd}

El RAG se llama "${node.title}"${node.shortDescription ? `: ${node.shortDescription}` : ""}. Una vez conectado, tu CLI agente va a tener acceso a estas tools: search_context (búsqueda vectorial semántica), get_skills, y run_cypher si el RAG tiene Neo4j habilitado. Usá tu propia API key de LLM para la inferencia — el RAG solo provee el contexto.`;

  const isAgnostic =
    node.inferenceModel?.toLowerCase() === "agnostic" ||
    node.advancedModels?.inferenceModel?.model?.toLowerCase() === "agnostic" ||
    node.advancedModels?.inferenceModel?.provider?.toLowerCase() === "agnostic";

  const copyToClipboard = (text: string) => navigator.clipboard.writeText(text);

  return (
    <motion.div
      initial={{ opacity: 0, x: 30 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -30 }}
      transition={{ duration: 0.3, ease: "easeInOut" }}
      className="flex flex-col h-full min-h-0"
    >
      {/* ── Header ── */}
      <header className="flex items-center gap-3 px-4 sm:px-6 py-4 border-b border-border/60 bg-card/80 backdrop-blur-sm flex-shrink-0">
        <Button variant="ghost" size="icon" className="h-9 w-9 flex-shrink-0" onClick={onBack} aria-label={t("dashboard.chat.backToList")}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0">
            <Bot className="h-5 w-5 text-primary" />
          </div>
          <div className="min-w-0">
            <h2 className="font-semibold text-sm text-foreground truncate">{node.title}</h2>
            <StarRating rating={chat.starCount} size="sm" className="mt-0.5" />
          </div>
        </div>
        <button onClick={chat.handleToggleStar} disabled={chat.starLoading}
          aria-label={chat.starred ? t("dashboard.chat.unstar") : t("dashboard.chat.star")}
          title={chat.starred ? t("dashboard.chat.unstar") : t("dashboard.chat.star")}
          className={`mono flex items-center gap-1.5 border px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider transition-all hover:scale-105 active:scale-95 disabled:opacity-50 ${
            chat.starred ? "border-amber-500 bg-amber-500/15 text-amber-400 hover:text-amber-300" : "border-white/10 bg-white/5 text-white/40 hover:border-amber-500 hover:text-amber-400"
          }`}>
          <Star className={`h-3.5 w-3.5 transition-all ${chat.starred ? "fill-current text-amber-400" : ""}`} />
          <span>{chat.starCount >= 1000 ? `${(chat.starCount / 1000).toFixed(1)}k` : chat.starCount}</span>
        </button>
        {node.category && (
          <span className="hidden sm:inline-flex text-[10px] px-2 py-0.5 font-medium rounded-full bg-secondary text-secondary-foreground">{node.category}</span>
        )}
      </header>

      {/* ── Body: Sidebar + Tab Panel ── */}
      <div className="flex-grow flex flex-col lg:flex-row min-h-0 bg-background overflow-hidden w-full">
        {/* Left panel: Node Meta & Stats (Desktop only) */}
        <div className="hidden lg:flex w-80 xl:w-96 flex-col border-r border-white/5 bg-[#0a0a0c]/60 p-6 overflow-y-auto space-y-6 flex-shrink-0">
          <div className="space-y-1">
            <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> AGENT_PROFILE"}</span>
            <h3 className="pixel text-xl text-[var(--accent-cyan)] uppercase tracking-wider">{node.title}</h3>
            <p className="mono text-[10px] text-white/50 leading-relaxed pt-2">{node.shortDescription}</p>
          </div>
          <div className="space-y-3 border-t border-b border-white/5 py-4">
            <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> PERFORMANCE_METRICS (RAGAS)"}</span>
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div className="border border-white/5 bg-black/40 p-2.5"><span className="mono text-[8px] text-white/40 block">FAITHFULNESS</span><span className="mono text-sm font-bold text-[var(--accent-cyan)]">{latestEval?.faithfulness != null ? `${(latestEval.faithfulness * 100).toFixed(1)}%` : "N/A"}</span></div>
              <div className="border border-white/5 bg-black/40 p-2.5"><span className="mono text-[8px] text-white/40 block">ANSWER REL.</span><span className="mono text-sm font-bold text-[var(--accent-green)]">{latestEval?.answer_relevance != null ? `${(latestEval.answer_relevance * 100).toFixed(1)}%` : "N/A"}</span></div>
              <div className="border border-white/5 bg-black/40 p-2.5"><span className="mono text-[8px] text-white/40 block">CTX PRECISION</span><span className="mono text-sm font-bold text-amber-400">{latestEval?.context_precision != null ? `${(latestEval.context_precision * 100).toFixed(1)}%` : "N/A"}</span></div>
              <div className="border border-white/5 bg-black/40 p-2.5"><span className="mono text-[8px] text-white/40 block">CTX RECALL</span><span className="mono text-sm font-bold text-rose-400">{latestEval?.context_recall != null ? `${(latestEval.context_recall * 100).toFixed(1)}%` : t("dashboard.chat.na")}</span></div>
            </div>
            {latestEval?.delta_q != null && (
              <div className="border border-white/5 bg-black/40 p-2.5"><span className="mono text-[8px] text-white/40 block">SEMANTIC LIFT (ΔQ)</span><span className={`mono text-sm font-bold ${latestEval.delta_q >= 0 ? "text-[var(--accent-green)]" : "text-[var(--accent-red)]"}`}>{latestEval.delta_q > 0 ? "+" : ""}{latestEval.delta_q.toFixed(3)}</span></div>
            )}
          </div>
          <div className="space-y-3 border-b border-white/5 pb-4">
            <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> COST_OF_USE"}</span>
            <div className="border border-white/5 bg-black/40 p-2.5 space-y-2">
              <div>
                <span className="mono text-[8px] text-white/40 block">PRICING</span>
                <span className="mono text-sm font-bold text-[var(--accent-cyan)] uppercase">
                  {node.pricingModel === "paid" ? `$${Number(node.pricePerCall || 0).toFixed(4)} / QUERY` : "FREE"}
                </span>
              </div>
              {(node.communityMcpTools || []).some((m: any) => Number(m?.price_per_call_cents) > 0) && (
                <div className="flex items-center gap-1.5 border border-amber-500/40 bg-amber-500/10 px-2 py-1 mono text-[9px] font-bold uppercase tracking-wider text-amber-400">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>{t("tabs.datacard.containsPaidMcp")}</span>
                </div>
              )}
            </div>
          </div>
          <div className="space-y-3 border-b border-white/5 pb-4">
            <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> LICENSE"}</span>
            <div className="border border-white/5 bg-black/40 p-2.5"><span className="mono text-[8px] text-white/40 block">LICENSE TYPE</span><span className="mono text-sm font-bold text-[var(--accent-cyan)] uppercase">{node.license || "MIT"}</span></div>
          </div>
          {chat.agnostic && !isGuest && (
            <div className="space-y-3 border-b border-white/5 pb-4">
              <span className="mono text-[8px] font-black uppercase tracking-widest text-[var(--accent-cyan)]/60">{">> YOUR INFERENCE MODEL"}</span>
              <div className="space-y-2">
                <div className="border border-white/5 bg-black/40 p-2.5 space-y-1.5"><label htmlFor="chat-consumer-provider" className="mono text-[8px] text-white/40 block">PROVIDER</label><select id="chat-consumer-provider" name="consumerProvider" value={chat.consumerProvider} onChange={(e) => { chat.setConsumerProvider(e.target.value); const models = providerModelIds[e.target.value] || []; if (models.length > 0) chat.setConsumerModel(models[0]); }} className="w-full bg-[#111114] border border-white/10 rounded-sm px-2 py-1.5 mono text-[10px] text-white outline-none focus:border-[var(--accent-cyan)] cursor-pointer">{providerOptions.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}</select></div>
                <div className="border border-white/5 bg-black/40 p-2.5 space-y-1.5"><label htmlFor="chat-consumer-model" className="mono text-[8px] text-white/40 block">MODEL</label><select id="chat-consumer-model" name="consumerModel" value={chat.consumerModel} onChange={(e) => chat.setConsumerModel(e.target.value)} className="w-full bg-[#111114] border border-white/10 rounded-sm px-2 py-1.5 mono text-[10px] text-white outline-none focus:border-[var(--accent-cyan)] cursor-pointer">{(providerModelIds[chat.consumerProvider] || []).map(m => <option key={m} value={m}>{m}</option>)}</select></div>
                <div className="border border-white/5 bg-black/40 p-2.5 space-y-1.5"><label htmlFor="chat-consumer-api-key" className="mono text-[8px] text-white/40 block">API KEY</label><div className="relative"><input id="chat-consumer-api-key" name="consumerApiKey" type={showConsumerKey ? "text" : "password"} placeholder="sk-••••••••" value={chat.consumerApiKey} onChange={(e) => chat.setConsumerApiKey(e.target.value)} className="w-full bg-transparent border border-white/10 rounded-sm px-2 py-1.5 pr-8 mono text-[10px] text-white outline-none focus:border-[var(--accent-cyan)] placeholder:text-white/20" /><button type="button" aria-label={showConsumerKey ? "Ocultar API key" : "Mostrar API key"} onClick={() => setShowConsumerKey(v => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 text-white/40 hover:text-white/70">{showConsumerKey ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}</button></div><p className="mono text-[7px] text-white/20 leading-relaxed">{t("dashboard.chat.apiKeyDisclaimer")}</p></div>
              </div>
            </div>
          )}
          <div className="space-y-2 pt-4"><button onClick={() => setShowAbout(true)} className="mono flex items-center gap-2 text-[8px] font-black uppercase tracking-widest text-white/30 transition-colors hover:text-white/60"><Info className="h-3 w-3" />{t("dashboard.chat.aboutThisNode")}</button></div>
          <div className="space-y-2"><span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{t("dashboard.chat.infrastructure")}</span><div className="space-y-1.5 mono text-[10px] text-white/60"><div className="flex justify-between border-b border-white/[0.02] pb-1"><span>{t("dashboard.chat.dbEngine")}:</span><span className="text-white/80 font-bold uppercase">{node.dbEngine}</span></div><div className="flex justify-between border-b border-white/[0.02] pb-1"><span>{t("dashboard.chat.dimensions")}:</span><span className="text-white/80 font-bold">{node.dimensions}d</span></div><div className="flex justify-between border-b border-white/[0.02] pb-1"><span>{t("dashboard.chat.entities")}:</span><span className="text-white/80 font-bold">{node.entities}</span></div></div></div>
          {node.limitations && node.limitations.length > 0 && (<div className="space-y-2"><span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{t("dashboard.chat.limitations")}</span><ul className="space-y-1 pl-3 list-disc text-[10px] text-white/50 leading-relaxed">{node.limitations.map((lim, i) => <li key={i}>{lim}</li>)}</ul></div>)}
          <div className="space-y-2"><span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{t("dashboard.chat.tags")}</span><div className="flex flex-wrap gap-1">{node.tags.map(tg => <span key={tg} className="mono border border-white/10 bg-black/40 px-1.5 py-0.5 text-[8px] uppercase tracking-wider text-white/50">{tg}</span>)}</div></div>
        </div>

        {/* Right side: Tab Panel */}
        <div className="flex-1 flex flex-col min-h-0 bg-background relative">
          {/* Tab Navigation */}
          <div className="flex items-center border-b border-border/30 bg-card/40 flex-shrink-0">
            <nav className="flex gap-0 px-2 sm:px-4" role="tablist">
              {TABS.map(tab => (
                <button key={tab.id} role="tab" aria-selected={activeTab === tab.id} onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium transition-all border-b-2 -mb-px ${activeTab === tab.id ? "border-[var(--accent-cyan)] text-[var(--accent-cyan)]" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                  {tab.icon}{tab.id === "chat" ? t("dashboard.chat.tabChat") : t("dashboard.chat.tabGateway")}
                </button>
              ))}
            </nav>
          </div>

          {/* ── CHAT TAB ── */}
          {activeTab === "chat" && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="flex items-center gap-4 px-4 sm:px-6 py-2 border-b border-border/30 bg-background flex-shrink-0 flex-wrap">
                <div className="flex items-center gap-1.5 text-[11px]"><span className="text-muted-foreground">Faithfulness</span><span className="font-semibold text-[var(--accent-cyan)]">{latestEval?.faithfulness != null ? `${(latestEval.faithfulness * 100).toFixed(1)}%` : "N/A"}</span></div><div className="w-px h-3 bg-border/60" />
                <div className="flex items-center gap-1.5 text-[11px]"><span className="text-muted-foreground">Ans. Relevance</span><span className="font-semibold text-[var(--accent-green)]">{latestEval?.answer_relevance != null ? `${(latestEval.answer_relevance * 100).toFixed(1)}%` : "N/A"}</span></div><div className="w-px h-3 bg-border/60" />
                <div className="flex items-center gap-1.5 text-[11px]"><span className="text-muted-foreground">Ctx. Precision</span><span className="font-semibold text-amber-400">{latestEval?.context_precision != null ? `${(latestEval.context_precision * 100).toFixed(1)}%` : "N/A"}</span></div><div className="w-px h-3 bg-border/60" />
                <div className="flex items-center gap-1.5 text-[11px]"><span className="text-muted-foreground">{t("dashboard.chat.ctxRecall")}</span><span className="font-semibold text-rose-400">{latestEval?.context_recall != null ? `${(latestEval.context_recall * 100).toFixed(1)}%` : t("dashboard.chat.na")}</span></div><div className="w-px h-3 bg-border/60" />
                <div className="flex items-center gap-1.5 text-[11px]">
                  <Coins className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="text-muted-foreground">{t("dashboard.chat.cost")}</span>
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                    {node.pricingModel === "paid" ? `$${Number(node.pricePerCall || 0).toFixed(4)} / call` : t("dashboard.chat.free")}
                  </span>
                  {(node.communityMcpTools || []).some((m: any) => Number(m?.price_per_call_cents) > 0) && (
                    <span className="ml-1 inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 mono text-[9px] font-bold uppercase tracking-wider text-amber-400">
                      <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                      {t("tabs.datacard.containsPaidMcp")}
                    </span>
                  )}
                </div>
              </div>
              <ChatHistory messages={chat.messages} isTyping={chat.isTyping} scrollRef={chat.scrollRef} ragId={node.id} />
              <div className="border-t border-border/60 bg-card/80 backdrop-blur-sm px-4 sm:px-6 py-3 flex-shrink-0">
                <div className="max-w-3xl mx-auto flex items-end gap-2">
                  <Textarea id="chat-message-input" name="message" aria-label={t("dashboard.chat.placeholder").replace("{title}", node.title)} ref={chat.textareaRef} value={chat.input} onChange={(e) => chat.setInput(e.target.value)} onKeyDown={chat.handleKeyDown} placeholder={t("dashboard.chat.placeholder").replace("{title}", node.title)} className="min-h-[44px] max-h-[120px] resize-none rounded-xl border-border/60 bg-background text-sm focus-visible:ring-1 focus-visible:ring-ring" rows={1} disabled={chat.isTyping} />
                  <Button size="icon" className="h-11 w-11 rounded-xl flex-shrink-0" onClick={chat.handleSend} disabled={!chat.input.trim() || chat.isTyping} aria-label={t("dashboard.chat.send")}>{chat.isTyping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</Button>
                </div>
              </div>
            </div>
          )}

          {/* ── API GATEWAY TAB ── */}
          {activeTab === "gateway" && (
            <div className="flex-1 flex flex-col min-h-0 overflow-y-auto p-4 sm:p-6 space-y-6">

              {/* Section 1: RAG API Keys */}
              <div className="space-y-3">
                <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> YOUR_RAG_API_KEYS"}</span>
                {gateway.keys.length === 0 ? (
                  <p className="mono text-[10px] text-white/40 italic">No tenés API keys generadas para este RAG.</p>
                ) : (
                  gateway.keys.map(key => (
                    <div key={key.id} className="border border-white/10 bg-black/20 rounded-lg p-3 space-y-2">
                      <div className="flex items-center gap-2">
                        {/* El listado ya no recibe la key completa (T3): solo el prefijo legible, sin reveal ni Copy. */}
                        <input id={`gateway-key-prefix-${key.id}`} name={`gatewayKeyPrefix-${key.id}`} aria-label="Prefijo de API key" type="text" value={key.api_key_prefix} readOnly className="flex-1 w-full bg-black/40 border border-white/10 rounded px-3 py-2 mono text-xs text-[var(--accent-cyan)] outline-none select-all" title="Prefijo de la API key (la key completa solo se muestra al crearla)" />
                        <Button variant="outline" size="sm" className="h-9 text-[var(--accent-red)] border-[var(--accent-red)]/30 hover:bg-[var(--accent-red)]/10" onClick={() => gateway.deleteKey(key.id)} disabled={gateway.isDeleting}>Delete</Button>
                      </div>
                      <p className="mono text-[9px] text-white/30">Created {new Date(key.created_at).toLocaleDateString()} {key.provider_name ? `• Provider: ${key.provider_name}` : ""}</p>
                    </div>
                  ))
                )}
              </div>

              {/* Section 2: Generate New Key */}
              <div className="space-y-3">
                <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> GENERATE_NEW_KEY"}</span>
                <div className="border border-white/10 bg-black/20 rounded-lg p-4 space-y-3">
                  <p className="mono text-[10px] text-white/50 leading-relaxed">
                    Generate a new API key to authenticate MCP connections to this RAG.
                  </p>

                  {/* Error Alert */}
                  {gateway.error && (
                    <div className="border border-red-500/30 bg-red-500/10 rounded p-2.5 text-xs text-red-300 flex items-start justify-between gap-2">
                      <span className="flex-1 font-mono text-[11px] leading-snug">{gateway.error}</span>
                      <button type="button" aria-label="Cerrar mensaje de error" onClick={gateway.clearError} className="text-red-400 hover:text-white text-xs font-bold px-1">✕</button>
                    </div>
                  )}

                  {/* Success Alert */}
                  {gateway.successMessage && (
                    <div className="border border-emerald-500/30 bg-emerald-500/10 rounded p-2.5 text-xs text-emerald-300 flex items-start justify-between gap-2">
                      <span className="flex-1 font-mono text-[11px] leading-snug">{gateway.successMessage}</span>
                      <button type="button" aria-label="Cerrar mensaje de éxito" onClick={gateway.clearSuccess} className="text-emerald-400 hover:text-white text-xs font-bold px-1">✕</button>
                    </div>
                  )}

                  <Button size="sm" onClick={() => { if (requireAuth("guest.reason.apiKey")) gateway.generateKey(); }} disabled={gateway.isCreating}>
                    {gateway.isCreating ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Plus className="h-3.5 w-3.5 mr-1.5" />}
                    Generate Key
                  </Button>
                </div>
              </div>

              {/* Section 3: Quick Start (only if keys exist) */}
              {gateway.keys.length > 0 && (
                <div className="space-y-3">
                  <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> QUICK_START"}</span>
                  <div className="border border-white/10 bg-black/20 rounded-lg overflow-hidden">
                    <div className="flex items-center justify-between px-3 py-2 border-b border-white/5 bg-white/[0.02]">
                      <span className="mono text-[9px] font-bold text-white/50 uppercase flex items-center gap-1.5"><Terminal className="h-3 w-3" /> Prompt for your CLI Agent</span>
                      <button onClick={() => copyToClipboard(agentPrompt)} className="mono text-[9px] text-[var(--accent-cyan)] hover:underline">Copy</button>
                    </div>
                    <pre className="p-3 text-[10px] text-white/70 font-mono overflow-x-auto whitespace-pre-wrap bg-transparent">{agentPrompt}</pre>
                  </div>
                </div>
              )}

              {/* Section 4: MCP Connection */}
              {gateway.keys.length > 0 && (
                <div className="space-y-3">
                  <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> MCP_CONNECTION"}</span>
                  <div className="border border-white/10 bg-black/20 rounded-lg p-3 space-y-3">
                    <p className="mono text-[10px] text-white/50 leading-relaxed">
                      Connect this RAG as a native MCP server to Command Code, Claude Code, Cursor, or any MCP-compatible client.
                    </p>
                    <div className="space-y-1.5">
                      <label htmlFor="gateway-mcp-url" className="mono text-[8px] text-white/30 block uppercase">MCP Endpoint URL</label>
                      <div className="flex items-center gap-2">
                        <input id="gateway-mcp-url" name="mcpUrl" aria-label="MCP Endpoint URL" type="text" value={mcpUrl} readOnly
                          className="flex-1 bg-black/40 border border-white/10 rounded px-3 py-2 mono text-xs text-[var(--accent-cyan)] outline-none select-all" />
                        <Button variant="outline" size="sm" className="h-9 flex-shrink-0" onClick={() => copyToClipboard(mcpUrl)}>Copy URL</Button>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor="gateway-mcp-cmd" className="mono text-[8px] text-white/30 block uppercase">CLI Command</label>
                      <div className="flex items-center gap-2">
                        <input id="gateway-mcp-cmd" name="mcpCliCommand" aria-label="CLI Command" type="text" value={mcpAddCmd} readOnly
                          className="flex-1 bg-black/40 border border-white/10 rounded px-3 py-2 mono text-xs text-[var(--accent-yellow)] outline-none select-all" />
                        <Button variant="outline" size="sm" className="h-9 flex-shrink-0" onClick={() => copyToClipboard(mcpAddCmd)}>Copy</Button>
                      </div>
                    </div>
                    <p className="mono text-[7px] text-white/20 leading-relaxed">
                      Uses the same API key for authentication. The MCP server exposes tools: search_context, run_cypher (Neo4j only), get_skills, and any attached MCP tools.
                    </p>
                  </div>
                </div>
              )}

              {/* Section 4: Authentication */}
              <div className="space-y-3">
                <span className="mono text-[8px] font-black uppercase tracking-widest text-white/30">{">> AUTHENTICATION"}</span>
                <div className="border border-white/10 bg-black/20 rounded-lg p-3 space-y-2">
                  <p className="mono text-[10px] text-white/60">Authenticate using your API key in either header:</p>
                  <div className="space-y-1">
                    <code className="block mono text-[10px] text-[var(--accent-cyan)] bg-black/40 px-2 py-1 rounded">Authorization: Bearer sk-rag-xxxxxxxx</code>
                    <code className="block mono text-[10px] text-[var(--accent-cyan)] bg-black/40 px-2 py-1 rounded">x-api-key: sk-rag-xxxxxxxx</code>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <AboutNodeDialog open={showAbout} onOpenChange={setShowAbout} node={node} />
    </motion.div>
  );
}
