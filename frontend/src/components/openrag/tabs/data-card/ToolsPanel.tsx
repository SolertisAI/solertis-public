/**
 * ToolsPanel — Panel de herramientas MCP del RAG Node.
 *
 * Soporta servidores MCP locales/personalizados y MCPs comunitarios indexados.
 * Muestra explícitamente el precio por llamada de cada MCP asociado (o FREE si es gratuito),
 * y permite al propietario buscar, vincular y desvincular MCPs comunitarios.
 */
"use client";

import React, { memo, useState } from "react";
import { Plus, Trash2, Search, CheckCircle2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Section } from "./Section";
import { useToolsCrud } from "@/hooks/useToolsCrud";
import { useCommunityMcpCrud, type CommunityMcpTool } from "@/hooks/useCommunityMcpCrud";
import { useConfirm } from "@/context/ConfirmationContext";
import { useLanguage } from "@/context/LanguageContext";

interface ToolsPanelProps {
  ragId: string;
  isOwner: boolean;
  accent: string;
  tools: unknown[];
  communityMcpTools?: CommunityMcpTool[];
}

function formatMcpPriceBadge(
  priceCents: number | undefined | null,
  freeLabel: string,
  perCallLabel: string,
) {
  const cents = Number(priceCents) || 0;
  if (cents <= 0) {
    return (
      <span className="mono inline-flex items-center rounded-sm border border-[var(--accent-green)]/30 bg-[var(--accent-green)]/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-[var(--accent-green)]">
        {freeLabel}
      </span>
    );
  }
  const usd = (cents / 100).toFixed(cents % 100 === 0 ? 2 : 2);
  return (
    <span className="mono inline-flex items-center rounded-sm border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-300">
      ${usd} {perCallLabel}
    </span>
  );
}

export const ToolsPanel = memo(function ToolsPanel({
  ragId,
  isOwner,
  accent,
  tools,
  communityMcpTools = [],
}: ToolsPanelProps) {
  const { t } = useLanguage();
  const confirm = useConfirm();
  const queryClient = useQueryClient();

  const {
    showAdd,
    setShowAdd,
    newTool,
    setNewTool,
    addTool,
    isAdding,
    deleteTool,
    isDeleting,
  } = useToolsCrud(ragId);

  const {
    loading: communityLoading,
    searchCommunityMcps,
    addCommunityMcpTool,
    removeCommunityMcpTool,
  } = useCommunityMcpCrud(ragId);

  const [showCommunityPicker, setShowCommunityPicker] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<CommunityMcpTool[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  const handleDeleteClick = async (toolId: string) => {
    const ok = await confirm({
      title: t("tabs.tools.deleteToolConfirmTitle"),
      description: "Esta acción eliminará la herramienta MCP personalizada del nodo RAG. ¿Continuar?",
      confirmText: t("tabs.tools.confirmDelete"),
      cancelText: t("tabs.tools.cancel"),
      destructive: true,
    });
    if (ok) {
      deleteTool(toolId);
    }
  };

  const handleSearchCommunity = async (q: string) => {
    setSearchQuery(q);
    const results = await searchCommunityMcps(q);
    setSearchResults(results);
    setHasSearched(true);
  };

  const handleOpenPicker = async () => {
    const next = !showCommunityPicker;
    setShowCommunityPicker(next);
    if (next && !hasSearched) {
      const results = await searchCommunityMcps("");
      setSearchResults(results);
      setHasSearched(true);
    }
  };

  const handleAttachMcp = async (mcp: CommunityMcpTool) => {
    const ok = await addCommunityMcpTool(ragId, mcp.id);
    if (ok) {
      toast.success(`MCP "${mcp.title}" vinculado al RAG.`);
      await queryClient.invalidateQueries({ queryKey: ["rag", ragId] });
    } else {
      toast.error("No se pudo vincular la herramienta MCP.");
    }
  };

  const handleDetachMcp = async (mcp: CommunityMcpTool) => {
    const confirmed = await confirm({
      title: t("tabs.tools.detachCommunity"),
      description: `¿Desvincular "${mcp.title}" de este RAG Node?`,
      confirmText: t("tabs.tools.confirmDelete"),
      cancelText: t("tabs.tools.cancel"),
      destructive: true,
    });
    if (!confirmed) return;

    const ok = await removeCommunityMcpTool(ragId, mcp.id);
    if (ok) {
      toast.success(`MCP "${mcp.title}" desvinculado.`);
      await queryClient.invalidateQueries({ queryKey: ["rag", ragId] });
    } else {
      toast.error("No se pudo desvincular la herramienta MCP.");
    }
  };

  const attachedIds = new Set((communityMcpTools || []).map((m) => m.id));

  return (
    <Section title={t("tabs.tools.title")}>
      {/* 1. Servidores MCP Comunitarios Asociados (con precio explícito por llamada o FREE) */}
      <div className="overflow-x-auto mb-6">
        <h4 className="mono text-[10px] uppercase tracking-widest text-white/50 mb-2">
          {t("tabs.tools.attachedCommunity")}
        </h4>
        <table className="w-full text-left mono text-xs">
          <thead>
            <tr
              className="border-b text-[10px] uppercase tracking-widest"
              style={{ borderColor: `${accent}30`, color: accent }}
            >
              <th className="pb-2 font-bold">{t("tabs.tools.name")}</th>
              <th className="pb-2 font-bold">{t("tabs.tools.description")}</th>
              <th className="pb-2 font-bold">{t("tabs.tools.price")}</th>
              {isOwner && <th className="pb-2 w-8" />}
            </tr>
          </thead>
          <tbody className="text-white/60">
            {communityMcpTools.map((mcp) => (
              <tr
                key={mcp.id}
                className="border-b border-white/5 transition-colors hover:bg-white/5 group"
              >
                <td className="py-3 text-white/90">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <span>{mcp.title || mcp.tool_name}</span>
                    {mcp.is_verified && (
                      <CheckCircle2 className="h-3 w-3 text-[var(--accent-cyan)] shrink-0" />
                    )}
                  </div>
                  <span className="block text-[10px] text-white/40">
                    {mcp.tool_name}
                    {mcp.creator_username ? ` · ${t("tabs.tools.by")}@${mcp.creator_username}` : ""}
                  </span>
                </td>
                <td className="py-3 text-white/60">
                  {mcp.description || mcp.tool_description || <span className="text-white/30">—</span>}
                </td>
                <td className="py-3 whitespace-nowrap">
                  {formatMcpPriceBadge(
                    mcp.price_per_call_cents,
                    t("tabs.tools.free").toUpperCase(),
                    t("tabs.tools.perCall"),
                  )}
                </td>
                {isOwner && (
                  <td className="py-3 w-8 text-center">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDetachMcp(mcp);
                      }}
                      disabled={communityLoading}
                      className="opacity-0 group-hover:opacity-100 transition-opacity text-red-500/60 hover:text-red-400 disabled:opacity-30"
                      title={t("tabs.tools.detachCommunity")}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {communityMcpTools.length === 0 && (
              <tr>
                <td colSpan={isOwner ? 4 : 3} className="py-3 text-center text-white/30 text-xs italic">
                  {t("tabs.tools.noAttachedCommunity")}
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {isOwner && (
          <div className="mt-3">
            <button
              onClick={handleOpenPicker}
              className="mono flex items-center gap-2 border border-dashed border-white/20 bg-black/20 px-3 py-1.5 text-xs font-bold uppercase tracking-widest text-white/60 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
            >
              <Plus className="h-3 w-3" />
              {t("tabs.tools.attachCommunityBtn")}
            </button>

            {showCommunityPicker && (
              <div className="border border-white/10 bg-black/40 p-4 space-y-3 mt-2">
                <p className="mono text-[10px] text-white/50">
                  {t("tabs.tools.communityToolsDesc")}
                </p>
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-white/40 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={searchQuery}
                    onChange={(e) => handleSearchCommunity(e.target.value)}
                    placeholder={t("tabs.tools.communitySearchPlaceholder")}
                    className="mono w-full rounded-sm border border-white/10 bg-[#111114] pl-8 pr-3 py-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                  />
                </div>
                <div className="max-h-52 overflow-y-auto divide-y divide-white/5">
                  {searchResults
                    .filter((item) => !attachedIds.has(item.id))
                    .map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="mono font-bold text-white/90 truncate">
                            {item.title || item.tool_name}
                          </div>
                          <div className="mono text-[10px] text-white/40 truncate">
                            {item.description || item.tool_description}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {formatMcpPriceBadge(
                            item.price_per_call_cents,
                            t("tabs.tools.free").toUpperCase(),
                            t("tabs.tools.perCall"),
                          )}
                          <button
                            onClick={() => handleAttachMcp(item)}
                            disabled={communityLoading}
                            className="mono rounded bg-[var(--accent-cyan)]/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--accent-cyan)] hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-40"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    ))}
                  {hasSearched &&
                    searchResults.filter((item) => !attachedIds.has(item.id)).length === 0 && (
                      <div className="py-3 text-center mono text-[11px] text-white/30">
                        {t("tabs.tools.noCommunityTools")}
                      </div>
                    )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. Tabla de Tools MCP Personalizadas/Locales */}
      <div className="overflow-x-auto mb-2">
        <h4 className="mono text-[10px] uppercase tracking-widest text-white/50 mb-2">
          {t("tabs.tools.directServers")}
        </h4>
        <table className="w-full text-left mono text-xs">
          <thead>
            <tr
              className="border-b text-[10px] uppercase tracking-widest"
              style={{ borderColor: `${accent}30`, color: accent }}
            >
              <th className="pb-2 font-bold">Name</th>
              <th className="pb-2 font-bold">Description</th>
              <th className="pb-2 font-bold">MCP URL</th>
              <th className="pb-2 font-bold">{t("tabs.tools.price")}</th>
              <th className="pb-2 font-bold">Status</th>
              {isOwner && <th className="pb-2 w-8" />}
            </tr>
          </thead>
          <tbody className="text-white/60">
            {tools.map((tool_item, idx) => {
              const tool = tool_item as Record<string, unknown>;
              const toolId = (typeof tool_item === "string" ? null : tool?.id) || `idx-${idx}`;
              const toolName = typeof tool_item === "string" ? tool_item : (tool?.name as string) || `Tool ${idx + 1}`;
              const toolDesc = typeof tool_item === "string" ? "" : (tool?.description as string) || "";
              const toolMcpUrl = typeof tool_item === "string" ? "" : (tool?.mcp_url as string) || "";
              const toolStatus = typeof tool_item === "string" ? "" : (tool?.status as string) || "";

              return (
                <tr
                  key={String(toolId)}
                  className="border-b border-white/5 transition-colors hover:bg-white/5 group"
                >
                  <td className="py-3 text-white/80">{toolName}</td>
                  <td className="py-3">{toolDesc}</td>
                  <td className="py-3 text-[var(--accent-cyan)] font-mono max-w-[200px] truncate">
                    {toolMcpUrl || <span className="text-white/30">—</span>}
                  </td>
                  <td className="py-3 whitespace-nowrap">
                    {formatMcpPriceBadge(
                      0,
                      t("tabs.tools.free").toUpperCase(),
                      t("tabs.tools.perCall"),
                    )}
                  </td>
                  <td className="py-3">
                    {toolStatus === "PROMOTED" ? (
                      <span className="mono inline-flex items-center gap-1 rounded-full bg-[var(--accent-green)]/10 px-2 py-0.5 text-[9px] uppercase tracking-wider text-[var(--accent-green)]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-green)]" />
                        Active
                      </span>
                    ) : toolStatus ? (
                      <span className="mono text-[9px] uppercase tracking-wider text-white/30">
                        {toolStatus}
                      </span>
                    ) : (
                      <span className="text-white/20">—</span>
                    )}
                  </td>
                  {isOwner && (
                    <td className="py-3 w-8 text-center">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteClick(String(toolId));
                        }}
                        disabled={isDeleting}
                        className="opacity-0 group-hover:opacity-100 transition-opacity text-red-500/60 hover:text-red-400 disabled:opacity-30"
                        title={t("tabs.tools.deleteTool")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
            {tools.length === 0 && (
              <tr>
                <td colSpan={isOwner ? 6 : 5} className="py-3 text-center text-white/30 text-xs italic">
                  {t("tabs.tools.noServers")}
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {isOwner && (
          <div className="mt-3">
            {!showAdd ? (
              <button
                onClick={() => setShowAdd(true)}
                className="mono flex items-center gap-2 border border-dashed border-white/20 bg-black/20 px-3 py-1.5 text-xs font-bold uppercase tracking-widest text-white/60 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
              >
                <Plus className="h-3 w-3" />
                {t("tabs.tools.addMcpLocal")}
              </button>
            ) : (
              <div className="border border-white/10 bg-black/40 p-4 space-y-3 mt-2">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1">
                    <span className="mono text-[8px] uppercase tracking-widest text-white/40">{t("tabs.tools.name")}</span>
                    <input
                      value={newTool.name}
                      onChange={(e) => setNewTool((prev) => ({ ...prev, name: e.target.value }))}
                      placeholder="Web_Search_API"
                      className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="mono text-[8px] uppercase tracking-widest text-white/40">URL Servidor MCP</span>
                    <input
                      value={newTool.mcpUrl}
                      onChange={(e) => setNewTool((prev) => ({ ...prev, mcpUrl: e.target.value }))}
                      placeholder="https://mcp-server.org/api"
                      className="mono w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                    />
                  </div>

                  <div className="flex flex-col gap-1 md:col-span-2">
                    <span className="mono text-[8px] uppercase tracking-widest text-white/40">Encabezados / API Key (Opcional)</span>
                    <input
                      value={newTool.headers}
                      onChange={(e) => setNewTool((prev) => ({ ...prev, headers: e.target.value }))}
                      placeholder='Ej: {"Authorization": "Bearer ..."}'
                      className="mono w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                    />
                  </div>

                  <div className="flex flex-col gap-1 md:col-span-2">
                    <span className="mono text-[8px] uppercase tracking-widest text-white/40">{t("tabs.tools.description")}</span>
                    <input
                      value={newTool.description}
                      onChange={(e) => setNewTool((prev) => ({ ...prev, description: e.target.value }))}
                      placeholder="Busca información en la web..."
                      className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-1">
                  <button
                    onClick={addTool}
                    disabled={isAdding}
                    className="mono rounded bg-[var(--accent-cyan)]/10 px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
                  >
                    {isAdding ? t("tabs.tools.saving") : t("tabs.tools.saveMcp")}
                  </button>
                  <button
                    onClick={() => {
                      setShowAdd(false);
                      setNewTool({ name: "", description: "", mcpUrl: "", headers: "" });
                    }}
                    className="mono text-xs text-white/50 hover:text-white transition-colors"
                  >
                    {t("tabs.tools.cancel")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Section>
  );
});
