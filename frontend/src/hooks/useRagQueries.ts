import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";
import { snakeToCamelRag, type RagNetwork } from "@/data/rags";

const DEFAULT_STALE_TIME = 5 * 60 * 1000; // 5 minutes

export function shouldRetryRagQuery(failureCount: number, err: unknown): boolean {
  const status =
    (err as { statusCode?: number; status?: number } | null | undefined)?.statusCode ??
    (err as { status?: number } | null | undefined)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return false;
  }
  return failureCount < 2;
}

export function useRags(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["rags"],
    queryFn: async () => {
      const res = await ragService.dashboard();
      if (res && res.data) {
        return res.data.map(snakeToCamelRag);
      }
      return [];
    },
    enabled: options.enabled !== false,
    staleTime: DEFAULT_STALE_TIME,
    retry: shouldRetryRagQuery,
    refetchOnWindowFocus: false,
  });
}

export function useTopCompetitions(limit = 4, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["top-competitions", limit],
    queryFn: async () => {
      const res = await ragService.getTopCompetitions(limit);
      if (res && res.data) {
        return res.data.map(snakeToCamelRag);
      }
      return [];
    },
    enabled: options.enabled !== false,
    staleTime: DEFAULT_STALE_TIME,
    retry: false,
  });
}

export function useTopTrending(limit = 4, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["top-trending", limit],
    queryFn: async () => {
      const res = await ragService.getTopTrending(limit);
      if (res && res.data) {
        return res.data.map(snakeToCamelRag);
      }
      return [];
    },
    enabled: options.enabled !== false,
    staleTime: DEFAULT_STALE_TIME,
    retry: false,
  });
}

export function useRag(id: string) {
  return useQuery({
    queryKey: ["rag", id],
    queryFn: async () => {
      const data = await ragService.getById(id);
      return data ? snakeToCamelRag(data) : null;
    },
    enabled: !!id,
    staleTime: DEFAULT_STALE_TIME,
    retry: shouldRetryRagQuery,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const ragData = query?.state?.data as RagNetwork | null | undefined;
      if (!ragData) return false;
      const sources = ragData.sources || [];
      const hasPending = sources.some((s: any) => {
        const sqlStatus = s.sqlSourceConfig?.ingestionStatus;
        // Fase 0: añade 'uploading' como estado activo y EXCLUYE
        // `sql_source_configs.ingestion_status === 'pending'` (fuente SQL creada
        // pero aún no ingestada) para evitar polling infinito en reposo.
        return (
          s.status === "uploading" ||
          s.status === "ingesting" ||
          s.status === "pending" ||
          s.status === "syncing" ||
          sqlStatus === "ingesting" ||
          sqlStatus === "syncing"
        );
      });
      return hasPending ? 5000 : false;
    },
  });
}

export function useUpdateBenchmarks() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, testCases }: { id: string; testCases: any[] }) =>
      ragService.updateBenchmarks(id, testCases),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["rag", variables.id] });
    },
  });
}




