/**
 * notebookService.ts
 *
 * Handles Jupyter Notebook upload, listing, and download for RAG nodes.
 * Execution is intentionally excluded — users download and run locally.
 */

import { apiRequest } from "./apiClient";

export interface ApiNotebook {
  id: string;
  rag_id: string;
  name: string;
  kernel_name: string;
  cell_count: number;
  last_run_at: string | null;
  file_size: number;
  votes: number;
  created_at: string;
  users: {
    id: string;
    username: string;
    avatar_seed: string;
    avatar_style: string;
    avatar_url: string | null;
  };
}

export const notebookService = {
  /**
   * GET /api/rags/:ragId/notebooks
   * List all notebooks for a RAG node.
   */
  async getNotebooks(ragId: string): Promise<ApiNotebook[]> {
    const res = await apiRequest<{ message: string; data: ApiNotebook[] }>(
      `/rags/${ragId}/notebooks`,
    );
    return res.data;
  },

  /**
   * POST /api/rags/:ragId/notebooks
   * Upload a new .ipynb notebook. The content is sent as a JSON string.
   */
  async uploadNotebook(
    ragId: string,
    name: string,
    content: string,
    description?: string,
  ): Promise<ApiNotebook> {
    const body: Record<string, string> = { name, content };
    if (description) {
      body.description = description;
    }
    const res = await apiRequest<{ message: string; data: ApiNotebook }>(
      `/rags/${ragId}/notebooks`,
      { method: "POST", body },
    );
    return res.data;
  },

  /**
   * GET /api/rags/:ragId/notebooks/:nid/download
   * Returns a signed URL to download the notebook.
   */
  async getDownloadUrl(
    ragId: string,
    nid: string,
  ): Promise<{ url: string; name: string }> {
    const res = await apiRequest<{
      message: string;
      data: { url: string; name: string };
    }>(`/rags/${ragId}/notebooks/${nid}/download`);
    return res.data;
  },

  /**
   * GET /api/rags/:ragId/notebooks/:nid/file
   * Fetch the raw .ipynb JSON content from the file endpoint.
   */
  async getNotebookFile(
    ragId: string,
    nid: string,
  ): Promise<Record<string, unknown>> {
    return apiRequest<Record<string, unknown>>(
      `/rags/${ragId}/notebooks/${nid}/file`,
    );
  },

  /**
   * DELETE /api/rags/:ragId/notebooks/:nid
   * Delete a notebook (owner or uploader only).
   */
  async deleteNotebook(ragId: string, nid: string): Promise<void> {
    await apiRequest(`/rags/${ragId}/notebooks/${nid}`, { method: "DELETE" });
  },
};
