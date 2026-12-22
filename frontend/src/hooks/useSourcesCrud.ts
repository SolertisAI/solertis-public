/**
 * useSourcesCrud — Hook especializado para el CRUD de fuentes de datos.
 *
 * Encapsula la lógica de estado local y las mutaciones de fuentes,
 * delegando en `useCrudMutation` para la gestión de la caché React Query.
 * El feedback visual (toast) queda en este hook (SRP).
 */
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";

import { ragService } from "@/services/ragService";
import { vectorizeDocumentForEdgeIngest } from "@/lib/edgeAiEmbedder";
import { useCrudMutation } from "./useCrudMutation";
import { type RagNetwork, type RagSource, snakeToCamelRag } from "@/data/rags";
import {
  validateSourcePayload,
  validateSqlSourcePayload,
} from "@/services/validationService";

// Tipo reducido del payload de fuente de datos
interface SourcePayload {
  source_id: string;
  name: string;
  description: string;
  concepts: string;
  url: string;
  content?: string;
  type?: "static_file" | "sql_db";
  connectionString?: string;
  tablesToIngest?: string;
  dbType?: string;
  columnMapping?: string;
}

/** Estado inicial del formulario de nueva fuente. */
const EMPTY_SOURCE: SourcePayload = {
  source_id: "",
  name: "",
  description: "",
  concepts: "",
  url: "",
};

/**
 * Hook que gestiona el CRUD de fuentes de datos de un RAG Node.
 *
 * @param ragId - ID del RAG Node.
 */
export function useSourcesCrud(ragId: string) {
  const queryClient = useQueryClient();

  const [showAdd, setShowAdd] = useState(false);
  const [newSource, setNewSource] = useState<SourcePayload>(EMPTY_SOURCE);
  const [sourceType, setSourceType] = useState<"static_file" | "sql_db">(
    "static_file"
  );

  // ------------------------------------------------------------------
  // Mutación: Añadir fuente
  // ------------------------------------------------------------------
  const addMutation = useCrudMutation<unknown, SourcePayload, RagNetwork>({
    ragId,
    mutationFn: async (targetRagId: string, payload: SourcePayload) => {
      // Fase 2: no depender solo del caché de React Query. Si falta el modelo de
      // embeddings en caché, consultar primero el RAG.
      let cachedRag = queryClient.getQueryData<RagNetwork>(["rag", targetRagId]);
      const hasEmbModel =
        cachedRag?.advancedModels?.embeddingModel?.model ||
        cachedRag?.embeddingModel;
      if (!hasEmbModel) {
        try {
          const res = await ragService.getById(targetRagId);
          const fresh = res ? snakeToCamelRag(res) : null;
          if (fresh) cachedRag = fresh;
        } catch {
          // fallback al caché si la consulta falla
        }
      }
      const embModel =
        cachedRag?.advancedModels?.embeddingModel?.model ||
        cachedRag?.embeddingModel ||
        "";
      const isEdgeAi =
        cachedRag?.advancedModels?.embeddingModel?.provider === "edge-ai" ||
        embModel.startsWith("edge-");

      if (payload.type !== "sql_db" && isEdgeAi && payload.content?.trim()) {
        const edgePayload = await vectorizeDocumentForEdgeIngest({
          text: payload.content,
          modelId: embModel || undefined,
          sourceId: payload.source_id || `edge_src_${Date.now()}`,
          fileName: payload.url || payload.name || "edge_source.txt",
        });
        if (edgePayload.chunks.length > 0) {
          return ragService.ingestEdgeChunksBatched(targetRagId, edgePayload);
        }
      }
      return ragService.addSource(targetRagId, payload);
    },
    queryKey: ["rag", ragId],

    updateCacheFn: (old, newItem, tempId) => {
      if (!old) return old as unknown as RagNetwork;
      const sources = old.sources || [];
      if (tempId) {
        return {
          ...old,
          sources: sources.map((s) =>
            s.id === tempId ? { ...s, ...(newItem as typeof s) } : s
          ),
        };
      }
      return { ...old, sources: [...sources, newItem as typeof sources[number]] };
    },

    mapPayloadToOptimistic: (payload, tempId) => {
      const base = {
        id: tempId,
        name: payload.name,
        description: payload.description,
        concepts: payload.concepts,
        url: payload.url,
        error: null,
      };
      if (payload.type === "sql_db") {
        return {
          ...base,
          type: "sql_db" as const,
          status: "pending" as const,
          sqlSourceConfig: {
            id: tempId + "_sql",
            dbType: (payload.dbType || "postgresql") as "postgresql",
            tablesToIngest: payload.tablesToIngest
              ? payload.tablesToIngest.split(/[\n,]/).map((t) => t.trim()).filter(Boolean)
              : [],
            ingestionStatus: "pending" as const,
          },
        };
      }
      return {
        ...base,
        type: "static_file" as const,
        status: "pending" as const,
      };
    },

    onSuccessCallback: () => {
      toast.success("Fuente de datos añadida exitosamente.");
    },
    onErrorCallback: (err, payload) => {
      toast.error(`Error al añadir la fuente: ${(err as Error).message}`);
      setNewSource(payload);
      setShowAdd(true);
    },
  });

  // ------------------------------------------------------------------
  // Mutación: Eliminar fuente
  // ------------------------------------------------------------------
  const deleteMutation = useCrudMutation<unknown, string, RagNetwork>({
    ragId,
    mutationFn: ragService.deleteSource as (
      ragId: string,
      payload: string
    ) => Promise<unknown>,
    queryKey: ["rag", ragId],
    updateCacheFn: (old, newItem) => {
      const deletedId = newItem as string;
      if (!old) return old as unknown as RagNetwork;
      const sources = old.sources || [];
      return {
        ...old,
        sources: sources.filter((s) => s.id !== deletedId),
      } as unknown as RagNetwork;
    },
    onSuccessCallback: () => {
      toast.success("Fuente de datos eliminada.");
    },
    onErrorCallback: (err) => {
      toast.error(`Error al eliminar la fuente: ${(err as Error).message}`);
    },
  });

  // ------------------------------------------------------------------
  // Mutación: Ingerir fuente SQL
  // ------------------------------------------------------------------
  const ingestMutation = useCrudMutation<unknown, string, RagNetwork>({
    ragId,
    mutationFn: ragService.ingestSqlSource as (
      ragId: string,
      sourceId: string
    ) => Promise<unknown>,
    queryKey: ["rag", ragId],
    updateCacheFn: (old, sourceId) => {
      if (!old) return old as unknown as RagNetwork;
      return {
        ...old,
        sources: (old.sources || []).map((s) => {
          if (s.id !== sourceId) return s;
          const rawCfg = s.sqlSourceConfig;
          const existingCfg = Array.isArray(rawCfg) ? rawCfg[0] : rawCfg;
          return {
            ...s,
            status: "ingesting" as const,
            sqlSourceConfig: {
              id: existingCfg?.id,
              dbType: existingCfg?.dbType || "postgresql",
              tablesToIngest: existingCfg?.tablesToIngest || [],
              columnMapping: existingCfg?.columnMapping || null,
              lastError: null,
              ingestionStatus: "ingesting" as const,
            },
          };
        }),
      } as unknown as RagNetwork;
    },
    onSuccessCallback: () => {
      toast.success("Ingesta SQL iniciada en segundo plano.");
    },
    onErrorCallback: (err) => {
      toast.error(`Error al iniciar ingesta SQL: ${(err as Error).message}`);
    },
  });

  // ------------------------------------------------------------------
  // Handlers públicos
  // ------------------------------------------------------------------

  const handleAdd = () => {
    if (sourceType === "sql_db") {
      const validation = validateSqlSourcePayload(
        newSource.name,
        newSource.connectionString || "",
        newSource.tablesToIngest || "",
        newSource.columnMapping
      );
      if (!validation.isValid) {
        validation.errors.forEach((e) => toast.error(e));
        return;
      }
      setShowAdd(false);
      const payload: SourcePayload = {
        source_id: newSource.source_id,
        name: newSource.name,
        description: newSource.description,
        concepts: newSource.concepts,
        url: "",
        type: "sql_db",
        connectionString: newSource.connectionString,
        tablesToIngest: newSource.tablesToIngest,
        dbType: newSource.dbType || "postgresql",
        columnMapping: newSource.columnMapping,
      };
      setNewSource(EMPTY_SOURCE);
      addMutation.mutate(payload);
    } else {
      const error = validateSourcePayload(newSource.name, newSource.url);
      if (error) {
        toast.error(error);
        return;
      }
      setShowAdd(false);
      setNewSource(EMPTY_SOURCE);
      addMutation.mutate(newSource);
    }
  };

  const handleCancel = () => {
    setShowAdd(false);
    setNewSource(EMPTY_SOURCE);
  };

  const handleIngest = useCallback(
    (sourceId: string) => {
      if (ingestMutation.isPending) return;
      ingestMutation.mutate(sourceId);
    },
    [ingestMutation]
  );

  return {
    showAdd,
    setShowAdd,
    newSource,
    setNewSource,
    sourceType,
    setSourceType,
    addSource: handleAdd,
    isAdding: addMutation.isPending,
    deleteSource: deleteMutation.mutate,
    isDeleting: deleteMutation.isPending,
    ingestSource: handleIngest,
    isIngesting: ingestMutation.isPending,
  };
}
