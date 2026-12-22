import { useQuery } from "@tanstack/react-query";
import { codeService } from "@/services/codeService";

export function useScripts(ragId: string) {
  return useQuery({
    queryKey: ["rag", ragId, "scripts"],
    queryFn: () => codeService.getScripts(ragId),
    enabled: !!ragId,
    staleTime: 2 * 60 * 1000,
  });
}
