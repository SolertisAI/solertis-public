/**
 * SOLERTIS — User profile data model.
 *
 * Designed to map 1:1 to a future Prisma model / backend `User` resource.
 * The fields here are the ones a user can self-edit; identity fields (id,
 * auth provider, role) are server-managed and intentionally NOT editable
 * from the profile form.
 */

import type { Role } from "./rags";

export type AvatarStyle =
  | "avataaars"
  | "bottts"
  | "identicon"
  | "pixel-art"
  | "adventurer"
  | "lorelei"
  | "thumbs";

export interface UserProfile {
  /** Stable identifier (server-assigned, e.g. Keycloak sub). */
  id: string;
  /** Display name shown across the UI. */
  username: string;
  /** Free-form professional title shown under the username. */
  headline: string;
  /** Longer bio supporting up to ~500 chars. */
  bio: string;
  /** Email for notifications and account recovery. */
  email: string;
  /** Location string (free text, e.g. "Buenos Aires, AR"). */
  location: string;
  /** Public-facing website / portfolio URL. */
  website: string;
  /** DiceBear avatar style. */
  avatarStyle: AvatarStyle;
  /** Seed fed to the avatar generator. */
  avatarSeed: string;
  /** Custom avatar URL (user-uploaded photo). When set, overrides DiceBear. */
  avatarUrl: string | null;
  /** Preferred role (the rest are still accessible via the header selector). */
  preferredRole: Role;
  /** Pronouns shown next to the headline. */
  pronouns: string;
  /** Skill tags used for search and matching. */
  skills: string[];
  /** Social links. */
  socials: {
    github: string;
    twitter: string;
    linkedin: string;
  };
  /** Server-managed stats (read-only on the client). */
  stats: {
    ragsCreated: number;
    contributions: number;
  };
  badges?: string[];
  /** User credit balance (USD). Used to pay for RAG consumption, bounties, etc. */
  credits: number;
}

/** Default profile used until the backend provides a real one. */
export const DEFAULT_PROFILE: UserProfile = {
  id: "local-alex-architect",
  username: "Alex_Architect",
  headline: "Senior Data Engineer @ SOLERTIS Core Team",
  bio: "Especialista en arquitecturas vectoriales de alta dimensión. Apasionado por la optimización de retrieval y la limpieza semántica de datos legales y financieros. Defensor del código abierto y auditor de modelos RLHF.",
  email: "alex.architect@solertis.io",
  location: "Buenos Aires, AR",
  website: "https://solertis.io/alex",
  avatarStyle: "avataaars",
  avatarSeed: "Alex_Architect",
  avatarUrl: null,
  preferredRole: "tecnico",
  pronouns: "she/her",
  skills: ["Vector Databases", "Neo4j", "RLHF", "RAG", "LangChain", "Python"],
  socials: {
    github: "alex-architect",
    twitter: "alex_arch",
    linkedin: "alex-architect",
  },
  stats: {
    ragsCreated: 12,
    contributions: 485,
  },
  credits: 240.5,
};

export const AVATAR_STYLES: { id: AvatarStyle; label: string }[] = [
  { id: "avataaars", label: "Avataaars" },
  { id: "bottts", label: "Bottts" },
  { id: "identicon", label: "Identicon" },
  { id: "pixel-art", label: "Pixel Art" },
  { id: "adventurer", label: "Adventurer" },
  { id: "lorelei", label: "Lorelei" },
  { id: "thumbs", label: "Thumbs" },
];

/**
 * Validation rules — mirror what the backend should enforce.
 * Keep these in sync with the eventual Zod schema on the server.
 */
export const PROFILE_VALIDATION = {
  username: { min: 3, max: 32, pattern: /^[a-zA-Z0-9_.-]+$/ },
  headline: { min: 4, max: 80 },
  bio: { min: 0, max: 500 },
  email: { pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
  website: { pattern: /^https?:\/\/\S+\.\S+$/i },
  skills: { max: 12 },
} as const;

export type ProfileFormErrors = Partial<
  Record<keyof typeof PROFILE_VALIDATION | "skills", string>
>;

export function validateProfile(
  profile: Partial<UserProfile>,
): ProfileFormErrors {
  const errors: ProfileFormErrors = {};

  if (profile.username !== undefined) {
    const v = PROFILE_VALIDATION.username;
    if (profile.username.length < v.min || profile.username.length > v.max) {
      errors.username = `Debe tener entre ${v.min} y ${v.max} caracteres`;
    } else if (!v.pattern.test(profile.username)) {
      errors.username = "Solo letras, números, puntos, guiones y guiones bajos";
    }
  }

  if (profile.headline !== undefined) {
    const v = PROFILE_VALIDATION.headline;
    if (profile.headline.length < v.min || profile.headline.length > v.max) {
      errors.headline = `Debe tener entre ${v.min} y ${v.max} caracteres`;
    }
  }

  if (profile.bio !== undefined) {
    const v = PROFILE_VALIDATION.bio;
    if (profile.bio.length > v.max) {
      errors.bio = `Máximo ${v.max} caracteres`;
    }
  }

  if (profile.email !== undefined) {
    if (!PROFILE_VALIDATION.email.pattern.test(profile.email)) {
      errors.email = "Email inválido";
    }
  }

  if (profile.website !== undefined && profile.website.length > 0) {
    if (!PROFILE_VALIDATION.website.pattern.test(profile.website)) {
      errors.website = "URL debe empezar con http(s)://";
    }
  }

  if (profile.skills !== undefined) {
    if (profile.skills.length > PROFILE_VALIDATION.skills.max) {
      errors.skills = `Máximo ${PROFILE_VALIDATION.skills.max} skills`;
    }
  }

  return errors;
}

/**
 * Builds the avatar URL for a given avatar config.
 * If avatarUrl is set (user-uploaded photo), returns it directly.
 * Otherwise, falls back to DiceBear generation.
 * Centralised so the same URL is reused between the header avatar,
 * the profile page, and the edit dialog preview.
 */
export function buildAvatarUrl(
  style: AvatarStyle,
  seed: string,
  backgroundColor = "000000",
  avatarUrl?: string | null,
): string {
  if (avatarUrl) return avatarUrl;
  return `https://api.dicebear.com/7.x/${style}/svg?seed=${encodeURIComponent(
    seed,
  )}&backgroundColor=${backgroundColor}`;
}
