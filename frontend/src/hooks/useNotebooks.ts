import { useQuery } from "@tanstack/react-query";
import { notebookService } from "@/services/notebookService";

export function useNotebooks(ragId: string) {
  return useQuery({
    queryKey: ["rag", ragId, "notebooks"],
    queryFn: () => notebookService.getNotebooks(ragId),
    enabled: !!ragId,
    staleTime: 2 * 60 * 1000,
  });
}
