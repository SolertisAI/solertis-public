/**
 * usePromptsCrud — Hook especializado para el CRUD de Prompts de un RAG Node.
 *
 * Encapsula la lógica de estado del formulario y las mutaciones de prompts,
 * delegando en `useCrudMutation` para la gestión de la caché React Query.
 */
import { useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";
import { useCrudMutation } from "./useCrudMutation";
import { type RagNetwork } from "@/data/rags";

// Tipo del payload de prompt
interface PromptPayload {
  label: string;
  text: string;
}

/** Estado inicial del formulario de nuevo prompt. */
const EMPTY_PROMPT: PromptPayload = {
  label: "",
  text: "",
};

/**
 * Hook que gestiona el CRUD de Prompts de un RAG Node.
 *
 * @param ragId - ID del RAG Node.
 */
export function usePromptsCrud(ragId: string) {
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [newPrompt, setNewPrompt] = useState<PromptPayload>(EMPTY_PROMPT);

  // ------------------------------------------------------------------
  // Mutación: Añadir prompt (con update optimista)
  // ------------------------------------------------------------------
  const addMutation = useCrudMutation<unknown, PromptPayload, RagNetwork>({
    ragId,
    mutationFn: ragService.addPrompt as (
      ragId: string,
      payload: PromptPayload
    ) => Promise<unknown>,
    queryKey: ["rag", ragId],

    updateCacheFn: (old, newItem, tempId) => {
      if (!old) return old as unknown as RagNetwork;
      const prompts = old.prompts || [];
      if (tempId) {
        // Los prompts no tienen id propio — el reemplazo se basa en label.
        return {
          ...old,
          prompts: prompts.map((p) =>
            p.label === (newItem as PromptPayload).label
              ? { ...p, ...(newItem as typeof p) }
              : p
          ),
        };
      }
      return {
        ...old,
        prompts: [...prompts, newItem as typeof prompts[number]],
      };
    },

    mapPayloadToOptimistic: (payload, _tempId) => ({
      label: payload.label,
      text: payload.text,
    }),

    onSuccessCallback: () => {
      toast.success("Prompt añadido.");
    },
    onErrorCallback: (err, payload) => {
      toast.error(`Error al añadir el prompt: ${(err as Error).message}`);
      // Reabrir formulario si falla
      setNewPrompt(payload);
      setShowAdd(true);
    },
  });

  // ------------------------------------------------------------------
  // Mutación: Eliminar prompt por índice (sin update optimista)
  // ------------------------------------------------------------------
  const deleteMutation = useCrudMutation<unknown, number, RagNetwork>({
    ragId,
    mutationFn: ragService.deletePrompt as (
      ragId: string,
      payload: number
    ) => Promise<unknown>,
    queryKey: ["rag", ragId],
    updateCacheFn: (old, newItem) => {
      const deletedIndex = newItem as number;
      if (!old) return old as unknown as RagNetwork;
      const prompts = old.prompts || [];
      return {
        ...old,
        prompts: prompts.filter((_, idx) => idx !== deletedIndex),
      } as unknown as RagNetwork;
    },
    onSuccessCallback: () => {
      toast.success("Prompt eliminado.");
    },
    onErrorCallback: (err) => {
      toast.error(`Error al eliminar el prompt: ${(err as Error).message}`);
    },
  });

  // ------------------------------------------------------------------
  // Handlers públicos con validación
  // ------------------------------------------------------------------

  /** Valida y dispara la mutación de creación. */
  const handleAdd = () => {
    if (!newPrompt.label.trim() || !newPrompt.text.trim()) {
      toast.error("Label y texto del prompt son obligatorios.");
      return;
    }
    // Cerrar formulario y limpiar estado de inmediato
    setShowAdd(false);
    setNewPrompt(EMPTY_PROMPT);
    addMutation.mutate(newPrompt);
  };

  return {
    showAdd,
    setShowAdd,
    newPrompt,
    setNewPrompt,
    addPrompt: handleAdd,
    isAdding: addMutation.isPending,
    deletePrompt: deleteMutation.mutate,
    isDeleting: deleteMutation.isPending,
  };
}
