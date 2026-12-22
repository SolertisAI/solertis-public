import { useQuery } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";

export function useTasks(ragId: string) {
  return useQuery({
    queryKey: ["rag", ragId, "tasks"],
    queryFn: () => ragService.getTasks(ragId),
    enabled: !!ragId,
    staleTime: 2 * 60 * 1000,
    placeholderData: [],
  });
}
