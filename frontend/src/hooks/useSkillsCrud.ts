/**
 * useSkillsCrud — Hook especializado para el CRUD de Skills de un RAG Node.
 *
 * Encapsula lógica de estado local, validación de archivos `.md` y mutaciones,
 * delegando en `useCrudMutation` la gestión de la caché React Query.
 */
import { useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";
import { useCrudMutation } from "./useCrudMutation";
import { type RagNetwork } from "@/data/rags";
import { validateSkillFile } from "@/services/validationService";

// Tipo reducido del payload de habilidad
interface SkillPayload {
  name: string;
  description: string;
  content: string;
}

/** Estado inicial del formulario de nueva skill. */
const EMPTY_SKILL: SkillPayload = {
  name: "",
  description: "",
  content: "",
};

/**
 * Hook que gestiona el CRUD de Skills de un RAG Node.
 *
 * @param ragId - ID del RAG Node.
 */
export function useSkillsCrud(ragId: string) {
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [newSkill, setNewSkill] = useState<SkillPayload>(EMPTY_SKILL);

  // ------------------------------------------------------------------
  // Mutación: Añadir skill (con update optimista)
  // ------------------------------------------------------------------
  const addMutation = useCrudMutation<unknown, SkillPayload, RagNetwork>({
    ragId,
    mutationFn: ragService.addSkill as (
      ragId: string,
      payload: SkillPayload
    ) => Promise<unknown>,
    queryKey: ["rag", ragId],

    updateCacheFn: (old, newItem, tempId) => {
      if (!old) return old as unknown as RagNetwork;
      const skills = old.skills || [];
      if (tempId) {
        return {
          ...old,
          skills: skills.map((s) =>
            s.id === tempId ? { ...s, ...(newItem as typeof s) } : s
          ),
        };
      }
      return { ...old, skills: [...skills, newItem as typeof skills[number]] };
    },

    mapPayloadToOptimistic: (payload, tempId) => ({
      id: tempId,
      name: payload.name,
      description: payload.description,
      content: payload.content,
    }),

    onSuccessCallback: () => {
      toast.success("Habilidad (Skill) añadida exitosamente.");
    },
    onErrorCallback: (err, payload) => {
      toast.error(`Error al añadir la habilidad: ${(err as Error).message}`);
      // Reabrir formulario si falla
      setNewSkill(payload);
      setShowAdd(true);
    },
  });

  // ------------------------------------------------------------------
  // Mutación: Eliminar skill (sin update optimista — por seguridad)
  // ------------------------------------------------------------------
  const deleteMutation = useCrudMutation<unknown, string, RagNetwork>({
    ragId,
    mutationFn: ragService.deleteSkill as (
      ragId: string,
      payload: string
    ) => Promise<unknown>,
    queryKey: ["rag", ragId],
    updateCacheFn: (old, newItem) => {
      const deletedId = newItem as string;
      if (!old) return old as unknown as RagNetwork;
      const skills = old.skills || [];
      return {
        ...old,
        skills: skills.filter((s) => s.id !== deletedId),
      } as unknown as RagNetwork;
    },
    onSuccessCallback: () => {
      toast.success("Habilidad (Skill) eliminada.");
    },
    onErrorCallback: (err) => {
      toast.error(`Error al eliminar la habilidad: ${(err as Error).message}`);
    },
  });

  // ------------------------------------------------------------------
  // Handler: carga de archivo .md con validación de dominio
  // ------------------------------------------------------------------

  /**
   * Lee un archivo `.md` y lo carga en el formulario.
   * Valida la extensión en la capa de dominio antes de proceder.
   */
  const handleFileLoad = (file: File) => {
    const validationError = validateSkillFile(file.name);
    if (validationError) {
      toast.error(validationError);
      return;
    }

    const reader = new FileReader();
    reader.onload = (evt) => {
      const text = evt.target?.result as string;
      setNewSkill((prev) => ({ ...prev, content: text }));
      toast.success("Archivo .md cargado localmente.");
    };
    reader.readAsText(file);
  };

  /** Valida el formulario y dispara la mutación de creación. */
  const handleAdd = () => {
    if (!newSkill.name.trim() || !newSkill.content.trim()) {
      toast.error(
        "El nombre y el archivo markdown de la habilidad son obligatorios."
      );
      return;
    }
    // Cerrar formulario y limpiar estado inmediatamente
    setShowAdd(false);
    setNewSkill(EMPTY_SKILL);
    addMutation.mutate(newSkill);
  };

  const handleCancel = () => {
    setShowAdd(false);
    setNewSkill(EMPTY_SKILL);
  };

  return {
    showAdd,
    setShowAdd,
    newSkill,
    setNewSkill,
    /** Carga un archivo .md y lo almacena en el estado del formulario. */
    loadSkillFile: handleFileLoad,
    addSkill: handleAdd,
    isAdding: addMutation.isPending,
    deleteSkill: deleteMutation.mutate,
    isDeleting: deleteMutation.isPending,
    cancelAdd: handleCancel,
  };
}
