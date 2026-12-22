/**
 * @file useAsyncJob.ts
 * @description React Query hook para polling de trabajos asíncronos.
 *
 * Usado por DataCardTab para monitorear evaluación RAGAS e ingesta
 * sin necesidad de WebSockets.
 */

import { useQuery } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";

const POLL_INTERVAL_MS = 2000; // polling cada 2s

/**
 * Hook que pollnea el estado de un job asíncrono cada 2s.
 * Se detiene cuando el job alcanza estado terminal (completed/failed/cancelled).
 *
 * @param jobId - ID del job a monitorear (null = no poll)
 * @returns { status, data, isRunning, isComplete, isError }
 */
export function useAsyncJob(jobId: string | null) {
  return useQuery({
    queryKey: ["async-job", jobId],
    queryFn: async () => {
      if (!jobId) return null;
      return ragService.getJobStatus(jobId);
    },
    enabled: !!jobId,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return POLL_INTERVAL_MS;

      // Dejar de poller cuando el job termina
      const terminal = ["completed", "failed", "cancelled"];
      if (terminal.includes(data.status)) {
        return false; // stop polling
      }
      return POLL_INTERVAL_MS;
    },
    staleTime: 0, // siempre refrescar
    refetchOnWindowFocus: true, // reflejo instantáneo al volver a la pestaña
  });
}
