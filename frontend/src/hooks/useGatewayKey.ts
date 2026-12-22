"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";
import { useAuth } from "@/context/AuthContext";

export interface RAGApiKey {
  id: string;
  /** Prefijo legible (sk-rag-xxxxxxxx). El listado ya no recibe la key completa (T3). */
  api_key_prefix: string;
  /** Show-once: solo presente en la respuesta de creación, nunca en listados. */
  api_key?: string;
  provider_name?: string;
  created_at: string;
}

export function useGatewayKey(ragId: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [showKeyMap, setShowKeyMap] = useState<Record<string, boolean>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const keysQuery = useQuery<RAGApiKey[]>({
    queryKey: ["rag", ragId, "api-keys"],
    queryFn: () => ragService.listApiKeys(ragId),
    // Sin `user` (invitado) no consultamos las API Keys → evita 401 al abrir ChatView.
    enabled: Boolean(ragId) && Boolean(user),
    staleTime: 30 * 1000,
  });

  const createMutation = useMutation({
    mutationFn: () => {
      setErrorMessage(null);
      setSuccessMessage(null);
      return ragService.createApiKey(ragId);
    },
    onSuccess: () => {
      setErrorMessage(null);
      setSuccessMessage("API Key MCP generada exitosamente.");
      queryClient.invalidateQueries({ queryKey: ["rag", ragId, "api-keys"] });
    },
    onError: (err: any) => {
      const msg = err?.message || "Error al generar la API key. Verifique su conexión y permisos.";
      setErrorMessage(msg);
      setSuccessMessage(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (keyId: string) => {
      setErrorMessage(null);
      setSuccessMessage(null);
      return ragService.deleteApiKey(ragId, keyId);
    },
    onSuccess: () => {
      setSuccessMessage("API Key eliminada.");
      queryClient.invalidateQueries({ queryKey: ["rag", ragId, "api-keys"] });
    },
    onError: (err: any) => {
      const msg = err?.message || "Error al eliminar la API key.";
      setErrorMessage(msg);
    },
  });

  const toggleShowKey = (keyId: string) => {
    setShowKeyMap((prev) => ({ ...prev, [keyId]: !prev[keyId] }));
  };

  const clearError = () => setErrorMessage(null);
  const clearSuccess = () => setSuccessMessage(null);

  return {
    keys: keysQuery.data || [],
    isLoading: keysQuery.isLoading,
    isCreating: createMutation.isPending,
    isDeleting: deleteMutation.isPending,
    error: errorMessage,
    successMessage,
    clearError,
    clearSuccess,
    showKeyMap,
    toggleShowKey,
    generateKey: () => createMutation.mutate(),
    deleteKey: (keyId: string) => deleteMutation.mutate(keyId),
  };
}
