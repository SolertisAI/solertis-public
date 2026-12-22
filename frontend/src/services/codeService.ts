import { apiRequest } from "./apiClient";
import type { ApiRagScript } from "@/types/api";

class CodeService {
  /**
   * Obtener scripts de un RAG
   */
  async getScripts(ragId: string): Promise<ApiRagScript[]> {
    const res = await apiRequest<{ message: string; data: ApiRagScript[] }>(`/rags/${ragId}/scripts`, {
      method: "GET",
    });
    return res.data;
  }

  /**
   * Obtener el contenido de un script específico (solo lectura, anti-IDOR en backend).
   */
  async getScriptById(ragId: string, scriptId: string): Promise<ApiRagScript> {
    const res = await apiRequest<{ message: string; data: ApiRagScript }>(
      `/rags/${ragId}/scripts/${scriptId}`,
      { method: "GET" },
    );
    return res.data;
  }

  /**
   * Crear un nuevo script en un RAG
   */
  async createScript(ragId: string, title: string, content: string): Promise<ApiRagScript> {
    const res = await apiRequest<{ message: string; data: ApiRagScript }>(`/rags/${ragId}/scripts`, {
      method: "POST",
      body: { title, content },
    });
    return res.data;
  }

  async deleteScript(ragId: string, scriptId: string): Promise<void> {
    await apiRequest(`/rags/${ragId}/scripts/${scriptId}`, { method: "DELETE" });
  }

  async getVoteStatuses(ragId: string): Promise<Record<string, boolean>> {
    const res = await apiRequest<{ data: Record<string, boolean> }>(`/rags/${ragId}/scripts/votes`);
    return res.data;
  }

  async toggleVote(ragId: string, scriptId: string): Promise<{ votes: number; voted: boolean }> {
    const res = await apiRequest<{ votes: number; voted: boolean }>(
      `/rags/${ragId}/scripts/${scriptId}/vote`,
      { method: "POST" },
    );
    return { votes: res.votes, voted: res.voted };
  }
}

export const codeService = new CodeService();
