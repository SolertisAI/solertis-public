"use client";

import React, { createContext, useContext, useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabaseClient";
import { setJwt, syncAuthSession, clearAuthSession } from "@/services/apiClient";
import { authService } from "@/services/authService";
import type { UserProfile } from "@/data/profile";
import { type WorkspaceMode } from "@/data/rags";
import { mapRawRole } from "@/lib/roles";

const PURGE_PREFIXES = ["solertis.create_", "solertis_consumer_"] as const;

export function purgeClientStorageOnSignOut(): void {
  if (typeof window === "undefined") return;

  const purgeStorage = (getStorage: () => Storage) => {
    try {
      const storage = getStorage();
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && PURGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key);
      }
    } catch {}
  };

  purgeStorage(() => window.localStorage);
  purgeStorage(() => window.sessionStorage);
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: UserProfile | null;
  loading: boolean;
  workspaceMode: WorkspaceMode;
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  /** Única fuente de verdad para el modo invitado (solo lectura). */
  isGuest: boolean;
  guestPromptReason: string | null;
  openGuestAuthPrompt: (reasonKey?: string) => void;
  closeGuestAuthPrompt: () => void;
  requestLoginFromGuest: (returnTo?: string) => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  profile: null,
  loading: true,
  workspaceMode: "consumidor",
  setWorkspaceMode: () => {},
  signOut: async () => {},
  refreshProfile: async () => {},
  isGuest: false,
  guestPromptReason: null,
  openGuestAuthPrompt: () => {},
  closeGuestAuthPrompt: () => {},
  requestLoginFromGuest: () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const currentUserIdRef = useRef<string | null>(null);
  const lastSyncedTokenRef = useRef<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(() => {
    if (typeof window !== "undefined") {
      const cached = window.localStorage.getItem("solertis.cached_profile");
      if (cached) {
        try {
          return JSON.parse(cached);
        } catch (e) {
          return null;
        }
      }
    }
    return null;
  });
  const [workspaceMode, setWorkspaceModeState] = useState<WorkspaceMode>(() => {
    if (typeof window !== "undefined") {
      const stored =
        window.localStorage.getItem("solertis.workspace_mode") ||
        window.localStorage.getItem("solertis.active_role") ||
        "consumidor";
      return mapRawRole(stored);
    }
    return "consumidor";
  });
  const [loading, setLoading] = useState(true);
  const [guestPromptReason, setGuestPromptReason] = useState<string | null>(null);

  const setWorkspaceMode = (mode: WorkspaceMode) => {
    setWorkspaceModeState(mode);
    if (typeof window !== "undefined") {
      window.localStorage.setItem("solertis.workspace_mode", mode);
      window.localStorage.removeItem("solertis.active_role");
    }
  };

  // ── Modo Invitado (Solo Lectura) ──────────────────────────────────────────
  const isGuest = !loading && !user;

  const openGuestAuthPrompt = (reasonKey = "guest.reason.generic") => {
    setGuestPromptReason(reasonKey);
  };

  const closeGuestAuthPrompt = () => {
    setGuestPromptReason(null);
  };

  const requestLoginFromGuest = (returnTo?: string) => {
    closeGuestAuthPrompt();
    const params = new URLSearchParams();
    params.set("auth", "1");
    // Preservar la ruta actual por defecto (deep-links tipo /rag/[id] o /mcp/[id]).
    const currentPath =
      typeof window !== "undefined" ? window.location.pathname : null;
    const target = returnTo || currentPath || undefined;
    if (
      target &&
      typeof target === "string" &&
      target.startsWith("/") &&
      !target.startsWith("//") &&
      target !== "/"
    ) {
      params.set("returnTo", target);
    }
    router.push(`/?${params.toString()}`);
  };

  // Sincronizar el perfil del usuario desde el backend o BD
  const syncProfile = async (userId: string, email: string) => {
    try {
      // Intentar obtener el perfil del backend
      const res = await authService.me();
      if (res) {
        const rawPrefRole = res.preferred_role as any;
        const mappedProfile: UserProfile = {
          id: userId,
          username: res.username || email.split("@")[0],
          headline: res.headline || "Miembro de Solertis",
          bio: res.bio || "",
          email: res.email,
          location: res.location || "",
          website: res.website || "",
          avatarStyle: (res.avatar_style || "bottts") as any,
          avatarSeed: res.avatar_seed || res.username || email.split("@")[0],
          avatarUrl: res.avatar_url || null,
          preferredRole: mapRawRole(rawPrefRole),
          pronouns: res.pronouns || "",
          skills: res.skills || [],
          socials: { 
            github: (res as any).github || "", 
            twitter: (res as any).twitter || "", 
            linkedin: (res as any).linkedin || "" 
          },
          credits: res.credits ?? 100,
          stats: {
            ragsCreated: res.rags_created ?? 0,
            contributions: res.contributions_count ?? 0,
          },
          badges: res.badges || [],
        };
        setProfile(mappedProfile);
        if (typeof window !== "undefined") {
          window.localStorage.setItem("solertis.cached_profile", JSON.stringify(mappedProfile));
        }
        
        // Inicializar modo de vista: preferir localStorage, si no preferredRole del perfil
        if (typeof window !== "undefined") {
          const storedMode =
            window.localStorage.getItem("solertis.workspace_mode") ||
            window.localStorage.getItem("solertis.active_role");
          if (storedMode) {
            setWorkspaceModeState(mapRawRole(storedMode));
          } else {
            setWorkspaceMode(mappedProfile.preferredRole);
          }
        } else {
          setWorkspaceModeState(mappedProfile.preferredRole);
        }
      }
    } catch (err: any) {
      // Si el perfil no existe, crearlo
      if (err.statusCode === 404 || (err.message && err.message.includes("no encontrado"))) {
        try {
          const username = email.split("@")[0];
          const newProfileRes = await authService.createProfile({
            id: userId,
            email,
            username,
            role: "consumidor",
          });
          const resProfile = newProfileRes.data;
          const rawPrefRole = resProfile.preferred_role as any;
          const mappedProfile: UserProfile = {
            id: resProfile.id || userId,
            username: resProfile.username,
            headline: resProfile.headline || "Miembro de Solertis",
            bio: resProfile.bio || "",
            email: resProfile.email,
            location: resProfile.location || "",
            website: resProfile.website || "",
            avatarStyle: (resProfile.avatar_style || "bottts") as any,
            avatarSeed: resProfile.avatar_seed || resProfile.username,
            avatarUrl: resProfile.avatar_url || null,
            preferredRole: mapRawRole(rawPrefRole),
            pronouns: resProfile.pronouns || "",
            skills: resProfile.skills || [],
            socials: { 
              github: (resProfile as any).github || "", 
              twitter: (resProfile as any).twitter || "", 
              linkedin: (resProfile as any).linkedin || "" 
            },
            credits: resProfile.credits ?? 100,
            stats: {
              ragsCreated: resProfile.rags_created ?? 0,
              contributions: resProfile.contributions_count ?? 0,
            },
            badges: resProfile.badges || [],
          };
          setProfile(mappedProfile);
          if (typeof window !== "undefined") {
            window.localStorage.setItem("solertis.cached_profile", JSON.stringify(mappedProfile));
          }
          
          if (typeof window !== "undefined") {
            const storedMode =
              window.localStorage.getItem("solertis.workspace_mode") ||
              window.localStorage.getItem("solertis.active_role");
            if (storedMode) {
              setWorkspaceModeState(mapRawRole(storedMode));
            } else {
              setWorkspaceMode(mappedProfile.preferredRole);
            }
          } else {
            setWorkspaceModeState(mappedProfile.preferredRole);
          }
        } catch (createErr) {
          console.error("Error al registrar perfil en backend:", createErr);
        }
      } else {
        console.error("Error cargando perfil del usuario:", err);
      }
    }
  };

  const refreshProfile = async () => {
    if (user) {
      await syncProfile(user.id, user.email || "");
    }
  };

  useEffect(() => {
    let cancelled = false;

    const syncSessionIfChanged = async (accessToken: string, expiresIn?: number) => {
      if (lastSyncedTokenRef.current === accessToken) return;
      lastSyncedTokenRef.current = accessToken;
      try {
        await syncAuthSession(accessToken, expiresIn);
      } catch {
        if (lastSyncedTokenRef.current === accessToken) {
          lastSyncedTokenRef.current = null;
        }
      }
    };

    // Safety timeout: si getSession tarda más de 8s, mostrar landing page
    const safetyTimer = setTimeout(() => {
      if (cancelled) return;
      console.warn('[Auth] getSession timed out after 8s, showing landing page');
      setLoading(false);
    }, 8000);

    // 1. Obtener la sesión activa inicial
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (cancelled) return;
      clearTimeout(safetyTimer);
      setSession(session);
      const initialUser = session?.user ?? null;
      setUser(initialUser);
      if (session?.access_token && initialUser) {
        currentUserIdRef.current = initialUser.id;
        syncSessionIfChanged(session.access_token, session.expires_in)
          .finally(() => {
            syncProfile(initialUser.id, initialUser.email || "").finally(() => {
              if (!cancelled) setLoading(false);
            });
          });
      } else {
        currentUserIdRef.current = null;
        lastSyncedTokenRef.current = null;
        setJwt(null);
        setProfile(null);
        if (!cancelled) setLoading(false);
      }
    }).catch((err) => {
      if (cancelled) return;
      clearTimeout(safetyTimer);
      console.error('[Auth] getSession failed:', err);
      setLoading(false);
    });

    // 2. Escuchar cambios en el estado de autenticación
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, currentSession) => {
        if (cancelled) return;
        setSession(currentSession);
        const newUser = currentSession?.user ?? null;

        if (!currentSession || !newUser || event === "SIGNED_OUT") {
          const hadSession = currentUserIdRef.current !== null;
          currentUserIdRef.current = null;
          lastSyncedTokenRef.current = null;
          setUser(null);
          setProfile(null);

          // Jamás emitir DELETE /api/auth/session en INITIAL_SESSION anónimo ni sin sesión previa.
          if (event === "SIGNED_OUT" || hadSession) {
            queryClient.clear();
            purgeClientStorageOnSignOut();
            await clearAuthSession().catch(() => {});
          } else {
            setJwt(null);
          }

          setLoading(false);
          return;
        }

        // Evitar recargas y estados de carga si el usuario es el mismo
        // (por ejemplo, al volver a enfocar la pestaña del navegador o al refrescar token)
        if (currentUserIdRef.current === newUser.id) {
          await syncSessionIfChanged(currentSession.access_token, currentSession.expires_in);
          return;
        }

        const prevUserId = currentUserIdRef.current;
        if (prevUserId && prevUserId !== newUser.id) {
          purgeClientStorageOnSignOut();
        }
        currentUserIdRef.current = newUser.id;
        setUser(newUser);
        // Cambio de identidad: limpiar la caché TanStack Query para impedir
        // contaminación cruzada entre respuestas públicas recortadas y datos privados.
        queryClient.clear();
        await syncSessionIfChanged(currentSession.access_token, currentSession.expires_in);

        setLoading(true);
        try {
          await syncProfile(newUser.id, newUser.email || "");
        } finally {
          if (!cancelled) setLoading(false);
        }
      }
    );

    return () => {
      cancelled = true;
      clearTimeout(safetyTimer);
      subscription.unsubscribe();
    };
  }, []);

  const signOut = async () => {
    setLoading(true);
    try {
      await supabase.auth.signOut();
      await clearAuthSession().catch(() => {});
    } finally {
      currentUserIdRef.current = null;
      lastSyncedTokenRef.current = null;
      setProfile(null);
      setUser(null);
      setSession(null);
      queryClient.clear();
      purgeClientStorageOnSignOut();
      if (typeof window !== "undefined") {
        window.localStorage.removeItem("solertis.cached_profile");
        window.localStorage.removeItem("solertis.cached_rags");
      }
      setLoading(false);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        loading,
        workspaceMode,
        setWorkspaceMode,
        signOut,
        refreshProfile,
        isGuest,
        guestPromptReason,
        openGuestAuthPrompt,
        closeGuestAuthPrompt,
        requestLoginFromGuest,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
