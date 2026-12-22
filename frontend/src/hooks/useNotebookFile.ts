import { useQuery } from "@tanstack/react-query";
import { notebookService } from "@/services/notebookService";
import { useAuth } from "@/context/AuthContext";

export function useNotebookFile(ragId: string, notebookId: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["rag", ragId, "notebook", notebookId, "file"],
    queryFn: () => notebookService.getNotebookFile(ragId, notebookId),
    enabled: !!user && !!ragId && !!notebookId,
    staleTime: 5 * 60 * 1000,
  });
}
