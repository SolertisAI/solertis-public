"use client";

import { useAuth } from "@/context/AuthContext";

/**
 * useGuestGuard — helper centralizado para el modo invitado (solo lectura).
 *
 * `requireAuth(reasonKey)` devuelve `true` si el usuario está autenticado;
 * en caso contrario abre el `GuestAuthModal` con una razón contextual y devuelve `false`,
 * para que el caller pueda abortar la acción antes de cualquier optimistic update.
 */
export function useGuestGuard() {
  const { user, loading, openGuestAuthPrompt } = useAuth();
  const isGuest = !loading && !user;

  const requireAuth = (reasonKey?: string): boolean => {
    if (user) return true;
    openGuestAuthPrompt(reasonKey);
    return false;
  };

  return { isGuest, loading, requireAuth };
}
