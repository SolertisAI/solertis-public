/**
 * useToolsCrud — Hook especializado para el CRUD de Tools MCP de un RAG Node.
 *
 * Encapsula la lógica de estado del formulario y las mutaciones de herramientas,
 * delegando en `useCrudMutation` para la gestión de la caché React Query.
 */
import { useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";
import { useCrudMutation } from "./useCrudMutation";
import { type RagNetwork } from "@/data/rags";

// Tipo del payload de herramienta MCP
interface ToolPayload {
  name: string;
  description: string;
  mcpUrl: string;
  headers: string;
}

/** Estado inicial del formulario de nueva herramienta. */
const EMPTY_TOOL: ToolPayload = {
  name: "",
  description: "",
  mcpUrl: "",
  headers: "",
};

/**
 * Hook que gestiona el CRUD de Tools MCP de un RAG Node.
 *
 * @param ragId - ID del RAG Node.
 */
export function useToolsCrud(ragId: string) {
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [newTool, setNewTool] = useState<ToolPayload>(EMPTY_TOOL);

  // ------------------------------------------------------------------
  // Mutación: Añadir herramienta (con update optimista)
  // ------------------------------------------------------------------
  const addMutation = useCrudMutation<unknown, ToolPayload, RagNetwork>({
    ragId,
    mutationFn: ragService.addTool as (
      ragId: string,
      payload: ToolPayload
    ) => Promise<unknown>,
    queryKey: ["rag", ragId],

    updateCacheFn: (old, newItem, tempId) => {
      if (!old) return old as unknown as RagNetwork;
      const tools = old.tools || [];
      if (tempId) {
        // Usar la aserción de tipo para satisfacer el tipado estricto del array de tools.
        const updatedTools = tools.map((t) => {
          const tool = t as Record<string, unknown>;
          const toolId = typeof t === "string" ? null : tool?.id;
          return toolId === tempId
            ? ({ ...tool, ...(newItem as Record<string, unknown>) } as typeof tools[number])
            : t;
        });
        return { ...old, tools: updatedTools } as RagNetwork;
      }
      return { ...old, tools: [...tools, newItem as typeof tools[number]] } as RagNetwork;
    },

    mapPayloadToOptimistic: (payload, tempId) => ({
      id: tempId,
      name: payload.name,
      description: payload.description,
      mcp_url: payload.mcpUrl,
      headers: payload.headers,
      status: "pending",
    }),

    onSuccessCallback: () => {
      toast.success("Herramienta añadida.");
    },
    onErrorCallback: (err, payload) => {
      toast.error(
        `Error al añadir el servidor MCP: ${(err as Error).message}`
      );
      // Reabrir formulario con datos originales
      setNewTool(payload);
      setShowAdd(true);
    },
  });

  // ------------------------------------------------------------------
  // Mutación: Eliminar herramienta (sin update optimista)
  // ------------------------------------------------------------------
  const deleteMutation = useCrudMutation<unknown, string, RagNetwork>({
    ragId,
    mutationFn: ragService.deleteTool as (
      ragId: string,
      payload: string
    ) => Promise<unknown>,
    queryKey: ["rag", ragId],
    updateCacheFn: (old, newItem) => {
      const deletedId = newItem as string;
      if (!old) return old as unknown as RagNetwork;
      const tools = old.tools || [];
      return {
        ...old,
        tools: tools.filter((t) => {
          const tool = t as Record<string, unknown>;
          const toolId = typeof t === "string" ? null : tool?.id;
          return toolId !== deletedId;
        }),
      } as unknown as RagNetwork;
    },
    onSuccessCallback: () => {
      toast.success("Herramienta eliminada.");
    },
    onErrorCallback: (err) => {
      toast.error(`Error al eliminar la herramienta: ${(err as Error).message}`);
    },
  });

  // ------------------------------------------------------------------
  // Handlers públicos con validación
  // ------------------------------------------------------------------

  /** Valida y dispara la mutación de creación. */
  const handleAdd = () => {
    if (!newTool.name.trim() || !newTool.mcpUrl.trim()) {
      toast.error(
        "El nombre y la URL del servidor MCP son obligatorios."
      );
      return;
    }
    // Cerrar formulario y limpiar estado inmediatamente
    setShowAdd(false);
    setNewTool(EMPTY_TOOL);
    addMutation.mutate(newTool);
  };

  return {
    showAdd,
    setShowAdd,
    newTool,
    setNewTool,
    addTool: handleAdd,
    isAdding: addMutation.isPending,
    deleteTool: deleteMutation.mutate,
    isDeleting: deleteMutation.isPending,
  };
}
