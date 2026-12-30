import { API_BASE_URL, getJwt } from "./apiClient";
import { apiRequest } from "./apiClient";
import type { UserProfile } from "@/data/profile";
import type { ApiRagNode } from "@/types/api";
import { mapRawRole } from "@/lib/roles";

/** Maps raw API user object to UserProfile. */
function mapApiUserToProfile(res: any): UserProfile {
  const rawPrefRole = res.preferred_role as any;
  return {
    id: res.id,
    username: res.username,
    headline: res.headline || "Miembro de Solertis",
    bio: res.bio || "",
    email: res.email || "",
    location: res.location || "",
    website: res.website || "",
    avatarStyle: (res.avatar_style || "bottts") as any,
    avatarSeed: res.avatar_seed || res.username,
    avatarUrl: res.avatar_url || null,
    preferredRole: mapRawRole(rawPrefRole),
    pronouns: res.pronouns || "",
    skills: res.skills || [],
    socials: { 
      github: res.github || "", 
      twitter: res.twitter || "", 
      linkedin: res.linkedin || "" 
    },
    credits: res.credits ?? 0,
    stats: {
      ragsCreated: res.rags_created ?? 0,
      contributions: res.contributions_count ?? 0,
    },
    badges: res.badges || [],
  };
}

export const userService = {
  async getUserByUsername(username: string): Promise<UserProfile> {
    const res = await apiRequest<{ data: any }>(`/users/${username}`);
    return mapApiUserToProfile(res.data);
  },

  /**
   * GET /api/users/:username/rags — lightweight privacy-safe RAGs for a profile page.
   * Returns private RAGs only when the authenticated viewer is the profile owner.
   */
  async getUserRags(username: string): Promise<ApiRagNode[]> {
    const res = await apiRequest<{ rags?: ApiRagNode[] }>(
      `/users/${encodeURIComponent(username)}/rags`
    );
    return Array.isArray(res?.rags) ? res.rags : [];
  },

  /**
   * Updates the authenticated user's profile via PATCH /api/auth/me.
   */
  async updateProfile(updates: Partial<UserProfile>): Promise<UserProfile> {
    // Map camelCase frontend fields to snake_case backend fields
    const payload: Record<string, any> = {};
    if (updates.username !== undefined) payload.username = updates.username;
    if (updates.headline !== undefined) payload.headline = updates.headline;
    if (updates.bio !== undefined) payload.bio = updates.bio;
    if (updates.email !== undefined) payload.email = updates.email;
    if (updates.location !== undefined) payload.location = updates.location;
    if (updates.website !== undefined) payload.website = updates.website;
    if (updates.avatarStyle !== undefined) payload.avatar_style = updates.avatarStyle;
    if (updates.avatarSeed !== undefined) payload.avatar_seed = updates.avatarSeed;
    if (updates.avatarUrl !== undefined) payload.avatar_url = updates.avatarUrl;
    if (updates.preferredRole !== undefined) payload.preferred_role = updates.preferredRole;
    if (updates.pronouns !== undefined) payload.pronouns = updates.pronouns;
    if (updates.skills !== undefined) payload.skills = updates.skills;
    if (updates.socials !== undefined) payload.socials = updates.socials;

    const res = await apiRequest<{ data: any }>("/auth/me", {
      method: "PATCH",
      body: payload,
    });
    return mapApiUserToProfile(res.data);
  },

  /**
   * Uploads an avatar image to the backend.
   * Returns the new avatar URL.
   */
  async uploadAvatar(file: File): Promise<string> {
    const formData = new FormData();
    formData.append("avatar", file);

    const token = getJwt();
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE_URL}/auth/me/avatar`, {
      method: "POST",
      credentials: "include",
      headers,
      body: formData,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: "Error al subir avatar" }));
      throw new Error(err.message || "Error al subir avatar");
    }

    const data = await res.json();
    return data.data.avatarUrl;
  },

  /**
   * Removes the user's custom avatar (resets to DiceBear).
   */
  async removeAvatar(): Promise<void> {
    await apiRequest("/auth/me/avatar", { method: "DELETE" });
  },

  /**
   * GET /api/users/me/reporting — opt-in de autoreporte (capa 3).
   */
  async getReportingOptIn(): Promise<{ contributorMode: boolean }> {
    const res = await apiRequest<{ data: { contributorMode: boolean } }>("/users/me/reporting");
    return res.data;
  },

  /**
   * PATCH /api/users/me/reporting — toggle opt-in como fuente de captura.
   */
  async setReportingOptIn(contributorMode: boolean): Promise<{ contributorMode: boolean }> {
    const res = await apiRequest<{ data: { contributorMode: boolean } }>("/users/me/reporting", {
      method: "PATCH",
      body: { contributorMode },
    });
    return res.data;
  },
};
