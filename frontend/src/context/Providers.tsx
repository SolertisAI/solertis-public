/**
 * Providers — árbol de proveedores globales de la aplicación.
 *
 * Orden de wrapping (de exterior a interior):
 *   QueryClientProvider → ConfirmationProvider → AuthProvider
 *
 * Incluye:
 *  - QueryClient configurado sin reintentos en mutations para que los
 *    hooks CRUD reviertan la caché de forma determinista.
 *  - ConfirmationProvider para acceso global a `useConfirm()`.
 */
"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { AuthProvider } from "./AuthContext";
import { ConfirmationProvider } from "./ConfirmationContext";
import { LanguageProvider } from "./LanguageContext";
import { GuestAuthModal } from "@/components/openrag/GuestAuthModal";

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60 * 1000, // 1 minute
            refetchOnWindowFocus: false,
          },
          mutations: {
            // Sin reintentos: los hooks CRUD deben revertir la caché optimista
            // en el primer fallo, no acumular estados intermedios inconsistentes.
            retry: false,
          },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>
      <LanguageProvider>
        <ConfirmationProvider>
          <AuthProvider>
            {children}
            <GuestAuthModal />
          </AuthProvider>
        </ConfirmationProvider>
      </LanguageProvider>
    </QueryClientProvider>
  );
}
