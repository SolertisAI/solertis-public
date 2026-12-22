/**
 * useCrudMutation — Hook genérico para operaciones CRUD con caché optimista.
 *
 * Principios aplicados:
 *  - DIP: Recibe `mutationFn` como dependencia inyectada en lugar de acoplar
 *    al ragService directamente.
 *  - OCP: El callback `updateCacheFn` permite extender la lógica de caché
 *    sin modificar este hook (cerrado a modificación, abierto a extensión).
 *  - SRP: Solo gestiona el ciclo de vida de la mutación y la caché;
 *    no emite toasts ni maneja UI (eso queda en los hooks específicos).
 *
 * Flujo optimista:
 *  1. onMutate   → inyecta un ítem temporal con `tempId` en la caché.
 *  2. onSuccess  → reemplaza el ítem temporal con la entidad real del servidor.
 *  3. onError    → revierte la caché al estado anterior (rollback).
 *  4. onSettled  → invalida la query en background (refetch silencioso).
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

interface UseCrudMutationOptions<TData, TPayload, TCacheData = unknown> {
  /** ID del RAG Node. Se inyecta como primer argumento en mutationFn. */
  ragId: string;

  /**
   * Función de mutación inyectada. Firma: (ragId, payload) => Promise<TData>.
   * Permite desacoplar el hook del servicio concreto (DIP).
   */
  mutationFn: (ragId: string, payload: TPayload) => Promise<TData>;

  /** Clave de la query en React Query que se debe actualizar. */
  queryKey: unknown[];

  /**
   * Callback genérico para manipular la caché de forma agnóstica a su
   * estructura interna. Recibe el estado anterior, el ítem nuevo/actualizado
   * y el `tempId` provisional (si aplica).
   *
   * - Si `tempId` está presente → reemplazar el ítem provisional con el real.
   * - Si `tempId` es undefined → insertar el nuevo ítem optimistamente.
   */
  updateCacheFn?: (
    old: TCacheData | undefined,
    item: unknown,
    tempId?: string
  ) => TCacheData;

  /**
   * Mapea el payload a un ítem provisional optimista para la caché.
   * El `tempId` es generado por el hook y debe incluirse en el ítem.
   */
  mapPayloadToOptimistic?: (payload: TPayload, tempId: string) => unknown;

  /** Callback opcional invocado tras una mutación exitosa. */
  onSuccessCallback?: (data: TData, payload: TPayload) => void;

  /** Callback opcional invocado tras un error de mutación. */
  onErrorCallback?: (error: Error, payload: TPayload) => void;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * Hook genérico de mutación CRUD con actualización optimista de la caché.
 *
 * @template TData      - Tipo devuelto por la mutación del servidor.
 * @template TPayload   - Tipo del payload enviado a la mutación.
 * @template TCacheData - Tipo del dato almacenado en la caché React Query.
 */
export function useCrudMutation<TData, TPayload, TCacheData = unknown>({
  ragId,
  mutationFn,
  queryKey,
  updateCacheFn,
  mapPayloadToOptimistic,
  onSuccessCallback,
  onErrorCallback,
}: UseCrudMutationOptions<TData, TPayload, TCacheData>) {
  const queryClient = useQueryClient();

  return useMutation({
    // Invoca la función inyectada pasando ragId y el payload de la mutación.
    mutationFn: (payload: TPayload) => mutationFn(ragId, payload),

    onMutate: async (payload: TPayload) => {
      // Cancelar queries en vuelo para evitar race conditions.
      await queryClient.cancelQueries({ queryKey });
      const previousData = queryClient.getQueryData<TCacheData>(queryKey);

      // Si se configuró la actualización optimista, inyectar/actualizar la caché.
      if (updateCacheFn && previousData !== undefined) {
        if (mapPayloadToOptimistic) {
          // Caso ADD: Inserción optimista con ID temporal
          const tempId = `temp-${Date.now()}`;
          const optimisticItem = mapPayloadToOptimistic(payload, tempId);

          queryClient.setQueryData<TCacheData>(queryKey, (old) =>
            updateCacheFn(old, optimisticItem)
          );

          return { previousData, tempId };
        } else {
          // Caso DELETE/UPDATE: Modificación directa de la caché con el payload
          queryClient.setQueryData<TCacheData>(queryKey, (old) =>
            updateCacheFn(old, payload)
          );
          return { previousData };
        }
      }

      return { previousData };
    },

    onError: (err: Error, payload: TPayload, context: { previousData?: TCacheData; tempId?: string } | undefined) => {
      // Rollback: restaurar el estado de la caché previo a la mutación.
      if (context?.previousData !== undefined) {
        queryClient.setQueryData(queryKey, context.previousData);
      }
      if (onErrorCallback) {
        onErrorCallback(err, payload);
      }
    },

    onSuccess: (
      data: TData,
      payload: TPayload,
      context: { previousData?: TCacheData; tempId?: string } | undefined
    ) => {
      // Extraer la entidad real del envoltorio estándar del apiClient { data: ... }.
      const serverItem =
        (data as unknown as { data?: unknown })?.data ?? data;

      // Reemplazar el ítem optimista con la entidad de dominio real del servidor.
      // Solo si existe un tempId y un actualizador de caché configurado.
      if (context?.tempId && serverItem && updateCacheFn) {
        queryClient.setQueryData<TCacheData>(queryKey, (old) =>
          updateCacheFn(old, serverItem, context.tempId)
        );
      }

      if (onSuccessCallback) {
        onSuccessCallback(data, payload);
      }
    },

    onSettled: () => {
      // Refetch de saneamiento en background para observadores activos.
      queryClient.invalidateQueries({ queryKey, refetchType: "active" });
    },
  });
}
