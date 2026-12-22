import { useQuery } from "@tanstack/react-query";
import { discussionService } from "@/services/discussionService";

export function useDiscussionList(ragId: string) {
  return useQuery({
    queryKey: ["rag", ragId, "discussions"],
    queryFn: () => discussionService.getDiscussions(ragId),
    enabled: !!ragId,
    staleTime: 2 * 60 * 1000,
  });
}
