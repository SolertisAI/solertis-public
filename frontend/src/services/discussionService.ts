import { apiRequest } from "./apiClient";
import type { ApiDiscussion, ApiDiscussionComment } from "../types/api";

export const discussionService = {
  /**
   * Obtiene la lista de discusiones para un RAG
   */
  async getDiscussions(ragId: string): Promise<ApiDiscussion[]> {
    const res = await apiRequest<{ message: string; data: ApiDiscussion[] }>(
      `/rags/${ragId}/discussions`
    );
    return res.data;
  },

  /**
   * Crea una nueva discusión
   */
  async createDiscussion(
    ragId: string,
    title: string,
    description: string,
    tags: string[] = []
  ): Promise<ApiDiscussion> {
    const res = await apiRequest<{ message: string; data: ApiDiscussion }>(
      `/rags/${ragId}/discussions`,
      { method: "POST", body: { title, description, tags } }
    );
    return res.data;
  },

  /**
   * Obtiene el detalle de una discusión y sus comentarios
   */
  async getDiscussionDetail(
    discussionId: string
  ): Promise<{ discussion: ApiDiscussion; comments: ApiDiscussionComment[] }> {
    const res = await apiRequest<{
      message: string;
      data: { discussion: ApiDiscussion; comments: ApiDiscussionComment[] };
    }>(`/discussions/${discussionId}`);
    return res.data;
  },

  /**
   * Agrega un comentario a una discusión
   */
  async addComment(
    discussionId: string,
    content: string
  ): Promise<ApiDiscussionComment> {
    const res = await apiRequest<{ message: string; data: ApiDiscussionComment }>(
      `/discussions/${discussionId}/comments`,
      { method: "POST", body: { content } }
    );
    return res.data;
  },

  /**
   * Alternar el voto en una discusión
   */
  async toggleVote(
    discussionId: string
  ): Promise<{ votes: number; voted: boolean }> {
    const res = await apiRequest<{ message: string; votes: number; voted: boolean }>(
      `/discussions/${discussionId}/vote`,
      { method: "POST", body: {} }
    );
    return res;
  },
};
