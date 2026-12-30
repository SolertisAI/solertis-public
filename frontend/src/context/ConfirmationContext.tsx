/**
 * ConfirmationContext — Servicio de confirmación modal centralizado.
 *
 * Evita la duplicación de estado local (isOpen, pendingAction) y el
 * marcado de AlertDialog en cada panel CRUD. Expone `useConfirm()` como
 * hook que devuelve una Promise<boolean>, alineado con el principio SRP.
 *
 * Correcciones arquitectónicas incorporadas:
 *  1. Escape/click fuera resuelve la Promise en `false` (onOpenChange).
 *  2. Doble-clic rápido cancela la Promise anterior antes de abrir una nueva.
 */
"use client";

import React, { createContext, useContext, useState, useRef } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

interface ConfirmationOptions {
  /** Título principal del modal (texto de acción, e.g. "ELIMINAR FUENTE"). */
  title: string;
  /** Descripción o advertencia secundaria mostrada al usuario. */
  description: string;
  /** Texto del botón de confirmación. Por defecto "Confirmar". */
  confirmText?: string;
  /** Texto del botón de cancelación. Por defecto "Cancelar". */
  cancelText?: string;
  /** Controla el color del botón: rojo para acciones destructivas, neutral para las demás. */
  destructive?: boolean;
}

interface ConfirmationContextType {
  /**
   * Abre el modal de confirmación y devuelve una Promise<boolean>.
   * `true` si el usuario confirmó, `false` si canceló o cerró el modal.
   */
  confirm: (options: ConfirmationOptions) => Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Contexto
// ---------------------------------------------------------------------------

const ConfirmationContext = createContext<ConfirmationContextType | undefined>(
  undefined
);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

/**
 * ConfirmationProvider — debe envolver la aplicación en `Providers.tsx`
 * para que `useConfirm()` esté disponible globalmente.
 */
export function ConfirmationProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [options, setOptions] = useState<ConfirmationOptions>({
    title: "",
    description: "",
  });
  // Ref para la función resolve de la Promise activa.
  const resolveRef = useRef<((value: boolean) => void) | null>(null);

  /**
   * Abre el modal y devuelve una Promise que se resuelve cuando el usuario
   * toma una decisión o cuando el modal se cierra externamente.
   */
  const confirm = (opts: ConfirmationOptions): Promise<boolean> => {
    // Corrección: Si hay una Promise pendiente (doble-clic), cancelarla antes
    // de abrir una nueva para evitar promesas colgadas (memory leaks).
    if (resolveRef.current !== null) {
      resolveRef.current(false);
      resolveRef.current = null;
    }

    setOptions(opts);
    setIsOpen(true);

    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
    });
  };

  /** El usuario hace clic en "Cancelar". */
  const handleCancel = () => {
    setIsOpen(false);
    resolveRef.current?.(false);
    resolveRef.current = null;
  };

  /** El usuario hace clic en "Confirmar". */
  const handleConfirm = () => {
    setIsOpen(false);
    resolveRef.current?.(true);
    resolveRef.current = null;
  };

  /**
   * Radix cierra el diálogo con Escape o click fuera → resolvemos en `false`
   * para evitar que la Promise quede sin resolver indefinidamente.
   */
  const handleOpenChange = (open: boolean) => {
    if (!open) {
      setIsOpen(false);
      resolveRef.current?.(false);
      resolveRef.current = null;
    }
  };

  return (
    <ConfirmationContext.Provider value={{ confirm }}>
      {children}
      <AlertDialog open={isOpen} onOpenChange={handleOpenChange}>
        <AlertDialogContent className="bg-[#111114] border border-white/20 text-white z-[9999] shadow-2xl backdrop-blur-xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="mono text-sm font-bold uppercase tracking-widest text-[var(--accent-cyan)]">
              {options.title}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-white/80 text-xs leading-relaxed mt-2">
              {options.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-6 flex items-center justify-end gap-3">
            <AlertDialogCancel
              onClick={handleCancel}
              className="border border-white/20 bg-white/10 hover:bg-white/20 text-white text-xs font-mono px-4 py-2 rounded-sm transition-all cursor-pointer"
            >
              {options.cancelText || "Cancelar"}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirm}
              className={
                options.destructive
                  ? "bg-red-600 hover:bg-red-500 text-white font-bold uppercase tracking-wider text-xs px-4 py-2 rounded-sm shadow-md transition-all border border-red-500 cursor-pointer"
                  : "bg-[var(--accent-cyan)] hover:bg-[var(--accent-cyan)]/80 text-black font-bold uppercase tracking-wider text-xs px-4 py-2 rounded-sm shadow-md transition-all cursor-pointer"
              }
            >
              {options.confirmText || "Confirmar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmationContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * Hook que expone la función `confirm()` del ConfirmationContext.
 * Lanza un error si se usa fuera del árbol del ConfirmationProvider.
 *
 * @example
 * const confirm = useConfirm();
 * const ok = await confirm({ title: "Eliminar", description: "¿Continuar?" });
 * if (ok) { ... }
 */
export function useConfirm(): (options: ConfirmationOptions) => Promise<boolean> {
  const context = useContext(ConfirmationContext);
  if (!context) {
    throw new Error("useConfirm debe ser usado dentro de ConfirmationProvider");
  }
  return context.confirm;
}
