import { useQuery } from "@tanstack/react-query";
import { discussionService } from "@/services/discussionService";

export function useDiscussionDetail(discussionId: string) {
  return useQuery({
    queryKey: ["discussion", discussionId],
    queryFn: () => discussionService.getDiscussionDetail(discussionId),
    enabled: !!discussionId,
    staleTime: 60 * 1000,
  });
}
