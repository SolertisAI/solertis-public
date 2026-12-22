import { useQuery } from "@tanstack/react-query";
import { ragService } from "@/services/ragService";

export function useForks(ragId: string) {
  return useQuery({
    queryKey: ["rag", ragId, "forks"],
    queryFn: () => ragService.getForks(ragId),
    enabled: !!ragId,
    staleTime: 2 * 60 * 1000,
  });
}
