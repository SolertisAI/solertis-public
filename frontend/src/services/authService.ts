/**
 * SOLERTIS — Auth service.
 *
 * Wraps registration / login / current-user calls against the Express backend.
 */

import { apiRequest } from "./apiClient";
import type { ApiUser } from "@/types/api";

export const authService = {
  /** POST /api/auth/profile — Sync profile after Supabase registration */
  async createProfile(input: {
    id: string;
    email: string;
    username: string;
    role: string;
  }): Promise<{ message: string; data: ApiUser }> {
    return apiRequest("/auth/profile", {
      method: "POST",
      body: input,
      skipAuth: true,
    });
  },

  /** GET /api/auth/me — current authenticated user. */
  async me(): Promise<ApiUser> {
    const res = await apiRequest<{ data: ApiUser }>("/auth/me");
    return res.data;
  },

  /** PATCH /api/auth/me — update editable profile fields. */
  async updateMe(patch: Partial<ApiUser>): Promise<ApiUser> {
    const res = await apiRequest<{ data: ApiUser }>("/auth/me", { method: "PATCH", body: patch });
    return res.data;
  },
};
