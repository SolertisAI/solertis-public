"use strict";

import { useState, useCallback } from "react";
import { ApiRequestError, apiRequest } from "@/services/apiClient";

export interface CommunityMcpTool {
  id: string;
  title: string;
  description: string;
  tool_name: string;
  tool_description: string;
  input_schema: any;
  output_schema?: any;
  runtime: string;
  endpoint_url: string;
  price_per_call_cents: number;
  creator_username: string;
  is_verified?: boolean;
  total_calls?: number;
}

export function useCommunityMcpCrud(ragId?: string) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paymentRequired, setPaymentRequired] = useState(false);

  const searchCommunityMcps = useCallback(async (query: string): Promise<CommunityMcpTool[]> => {
    try {
      setLoading(true);
      setError(null);
      const response = await apiRequest<{ data: CommunityMcpTool[] }>(`/mcp/search`, {
        query: { q: query },
      });
      return response.data || [];
    } catch (err: any) {
      setError(err.message || "Error al buscar herramientas MCP de la comunidad.");
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  const addCommunityMcpTool = useCallback(
    async (targetRagId: string, mcpNodeId: string): Promise<boolean> => {
      try {
        setLoading(true);
        setError(null);
        await apiRequest(`/rags/${targetRagId}/mcp-tools`, {
          method: "POST",
          body: { mcpNodeId },
        });
        return true;
      } catch (err: any) {
        setError(err.message || "Error al agregar herramienta MCP comunitaria.");
        return false;
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const removeCommunityMcpTool = useCallback(
    async (targetRagId: string, mcpNodeId: string): Promise<boolean> => {
      try {
        setLoading(true);
        setError(null);
        await apiRequest(`/rags/${targetRagId}/mcp-tools/${mcpNodeId}`, {
          method: "DELETE",
        });
        return true;
      } catch (err: any) {
        setError(err.message || "Error al remover herramienta MCP comunitaria.");
        return false;
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const invokeMcpNode = useCallback(
    async (
      mcpNodeId: string,
      payload: any,
    ): Promise<{
      data?: any;
      meta?: any;
      error?: string;
      paymentRequired?: boolean;
      statusCode?: number;
    }> => {
      try {
        setLoading(true);
        setError(null);
        setPaymentRequired(false);
        const res = await apiRequest<{ data: any; meta: any }>(`/mcp/${mcpNodeId}/invoke`, {
          method: "POST",
          body: payload,
        });
        return res;
      } catch (err: any) {
        const statusCode =
          err instanceof ApiRequestError
            ? err.statusCode
            : typeof err?.statusCode === "number"
              ? err.statusCode
              : undefined;
        if (statusCode === 402) {
          const msg =
            err?.message ||
            "Créditos insuficientes para invocar esta herramienta MCP (402 Payment Required).";
          setPaymentRequired(true);
          setError(msg);
          return { error: msg, paymentRequired: true, statusCode: 402 };
        }
        const errMsg = err?.message || "Error al invocar el MCP Node.";
        setError(errMsg);
        return { error: errMsg, statusCode };
      } finally {
        setLoading(false);
      }
    },
    []
  );

  return {
    loading,
    error,
    paymentRequired,
    searchCommunityMcps,
    addCommunityMcpTool,
    removeCommunityMcpTool,
    invokeMcpNode,
  };
}
