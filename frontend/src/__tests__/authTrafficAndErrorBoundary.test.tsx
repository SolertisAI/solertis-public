import React, { Suspense } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, renderHook, act, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// ── Mocks hoisted para AuthContext, páginas detalle y hooks ──────────────────
const mocks = vi.hoisted(() => ({
  onAuthStateChangeCb: null as null | ((event: string, session: unknown) => Promise<void> | void),
  unsubscribe: vi.fn(),
  routerPush: vi.fn(),
  getSession: vi.fn(),
  signOut: vi.fn(),
  syncAuthSession: vi.fn(),
  clearAuthSession: vi.fn(),
  setJwt: vi.fn(),
  getJwt: vi.fn(() => null as string | null),
  authMe: vi.fn(),
  authCreateProfile: vi.fn(),
  useRag: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.routerPush }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: () => mocks.getSession(),
      onAuthStateChange: (cb: (event: string, session: unknown) => Promise<void> | void) => {
        mocks.onAuthStateChangeCb = cb;
        return { data: { subscription: { unsubscribe: mocks.unsubscribe } } };
      },
      signOut: () => mocks.signOut(),
    },
  },
}));

vi.mock("@/services/authService", () => ({
  authService: {
    me: (...args: unknown[]) => mocks.authMe(...args),
    createProfile: (...args: unknown[]) => mocks.authCreateProfile(...args),
  },
}));

vi.mock("@/services/apiClient", async () => {
  const actual = await vi.importActual<typeof import("@/services/apiClient")>("@/services/apiClient");
  return {
    ...actual,
    syncAuthSession: (...args: unknown[]) => mocks.syncAuthSession(...args),
    clearAuthSession: (...args: unknown[]) => mocks.clearAuthSession(...args),
    setJwt: (...args: unknown[]) => mocks.setJwt(...args),
    getJwt: () => mocks.getJwt(),
  };
});

vi.mock("@/hooks/useRagQueries", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/useRagQueries")>("@/hooks/useRagQueries");
  return {
    ...actual,
    useRag: (...args: unknown[]) => mocks.useRag(...args),
  };
});

vi.mock("@/components/openrag/RagDetailPage", () => ({
  RagDetailPage: ({ rag }: { rag: { name?: string } }) => <div data-testid="rag-detail">{rag?.name}</div>,
}));

vi.mock("@/components/openrag/Footer", () => ({
  Footer: () => <footer data-testid="footer" />,
}));

vi.mock("@/context/LanguageContext", () => ({
  useLanguage: () => ({
    t: (key: string) => key,
    language: "es",
    setLanguage: vi.fn(),
  }),
}));

vi.mock("@/hooks/useGuestGuard", () => ({
  useGuestGuard: () => ({
    isGuest: false,
    requireAuth: vi.fn(() => true),
    loading: false,
  }),
}));

import { AuthProvider, useAuth } from "@/context/AuthContext";
import { ApiRequestError } from "@/services/apiClient";
import { shouldRetryRagQuery } from "@/hooks/useRagQueries";
import { ragService } from "@/services/ragService";
import { useProviderOptions } from "@/hooks/useRegistry";
import { resetRegistryCache } from "@/data/modelRegistry";
import RagRoute from "@/app/rag/[id]/page";
import { RSlugClientPage } from "@/app/r/[slug]/RSlugClientPage";
import AppError from "@/app/error";

function createTestWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    );
  };
}

function makeApiError(message: string, statusCode: number, path = "/rags/test") {
  return new ApiRequestError({
    message,
    error: `HTTP_${statusCode}`,
    mensaje: message,
    statusCode,
    timestamp: new Date().toISOString(),
    path,
  });
}

describe("Phase 2.5 — Auth Traffic, Retry, Detail Recovery, SSE, Registry & ErrorBoundary", () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = window.location;

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetRegistryCache();
    mocks.onAuthStateChangeCb = null;
    mocks.getSession.mockResolvedValue({ data: { session: null } });
    mocks.signOut.mockResolvedValue({ error: null });
    mocks.syncAuthSession.mockResolvedValue(undefined);
    mocks.clearAuthSession.mockResolvedValue(undefined);
    mocks.authMe.mockResolvedValue(null);
    mocks.useRag.mockReturnValue({
      data: null,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    if (window.location !== originalLocation) {
      Object.defineProperty(window, "location", {
        configurable: true,
        writable: true,
        value: originalLocation,
      });
    }
  });

  // ── 1. AuthContext (D15 + higiene signOut) ────────────────────────────────
  describe("1. AuthContext traffic hygiene & signOut cleanup (D15)", () => {
    it("INITIAL_SESSION con session=null hace 0 llamadas a clearAuthSession", async () => {
      const wrapper = createTestWrapper();
      const { result } = renderHook(() => useAuth(), { wrapper });

      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(mocks.onAuthStateChangeCb).toBeTruthy();

      await act(async () => {
        await mocks.onAuthStateChangeCb!("INITIAL_SESSION", null);
      });

      expect(mocks.clearAuthSession).not.toHaveBeenCalled();
      expect(mocks.syncAuthSession).not.toHaveBeenCalled();
    });

    it("SIGNED_OUT dispara exactamente 1 llamada a clearAuthSession", async () => {
      const session = {
        access_token: "tok-a.b.c",
        expires_in: 3600,
        user: { id: "user-1", email: "u1@example.com" },
      };
      mocks.getSession.mockResolvedValue({ data: { session } });

      const wrapper = createTestWrapper();
      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.user?.id).toBe("user-1"));

      mocks.clearAuthSession.mockClear();

      await act(async () => {
        await mocks.onAuthStateChangeCb!("SIGNED_OUT", null);
      });

      expect(mocks.clearAuthSession).toHaveBeenCalledTimes(1);
    });

    it("re-login inmediato tras SIGNED_OUT vuelve a invocar syncAuthSession incluso reutilizando el mismo token", async () => {
      const reusedToken = "reused.jwt.token";
      const session = {
        access_token: reusedToken,
        expires_in: 3600,
        user: { id: "user-1", email: "u1@example.com" },
      };
      mocks.getSession.mockResolvedValue({ data: { session } });

      const wrapper = createTestWrapper();
      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(mocks.syncAuthSession).toHaveBeenCalledTimes(1));

      await act(async () => {
        await mocks.onAuthStateChangeCb!("SIGNED_OUT", null);
      });
      expect(mocks.clearAuthSession).toHaveBeenCalledTimes(1);

      await act(async () => {
        await mocks.onAuthStateChangeCb!("SIGNED_IN", session);
      });
      expect(mocks.syncAuthSession).toHaveBeenCalledTimes(2);
      expect(mocks.syncAuthSession).toHaveBeenLastCalledWith(reusedToken, 3600);
      expect(result.current.user?.id).toBe("user-1");
    });

    it("signOut() limpia localStorage (solertis.create_*, solertis_consumer_*) incluso si supabase.auth.signOut() rechaza por red", async () => {
      window.localStorage.setItem("solertis.create_form", '{"name":"draft"}');
      window.localStorage.setItem("solertis_consumer_history", "[]");
      window.localStorage.setItem("unrelated_pref", "keep-me");
      mocks.signOut.mockRejectedValueOnce(new Error("Network failure"));

      const wrapper = createTestWrapper();
      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.loading).toBe(false));

      await act(async () => {
        await expect(result.current.signOut()).rejects.toThrow("Network failure");
      });

      expect(window.localStorage.getItem("solertis.create_form")).toBeNull();
      expect(window.localStorage.getItem("solertis_consumer_history")).toBeNull();
      expect(window.localStorage.getItem("unrelated_pref")).toBe("keep-me");
    });
  });

  // ── 2. useRagQueries & páginas detalle con ApiRequestError (D14) ──────────
  describe("2. shouldRetryRagQuery & detail pages error recovery (D14)", () => {
    it("shouldRetryRagQuery no reintenta 404 y sí reintenta 503 / 0 hasta failureCount < 2", () => {
      expect(shouldRetryRagQuery(0, makeApiError("Not found", 404))).toBe(false);
      expect(shouldRetryRagQuery(0, makeApiError("Unavailable", 503))).toBe(true);
      expect(shouldRetryRagQuery(1, makeApiError("Unavailable", 503))).toBe(true);
      expect(shouldRetryRagQuery(2, makeApiError("Unavailable", 503))).toBe(false);
      expect(shouldRetryRagQuery(0, makeApiError("Network error", 0))).toBe(true);
      expect(shouldRetryRagQuery(2, makeApiError("Network error", 0))).toBe(false);
    });

    it("app/rag/[id]/page.tsx muestra estado recuperable ante 503 con botón Reintentar, y 404 ante 404", async () => {
      const refetch = vi.fn();
      mocks.useRag.mockReturnValue({
        data: null,
        isLoading: false,
        error: makeApiError("Service unavailable", 503),
        refetch,
      });

      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const params503 = Promise.resolve({ id: "rag-503" });
      let rerenderFn!: ReturnType<typeof render>["rerender"];
      await act(async () => {
        const rendered = render(
          <QueryClientProvider client={qc}>
            <Suspense fallback={<div>loading</div>}>
              <RagRoute params={params503} />
            </Suspense>
          </QueryClientProvider>,
        );
        rerenderFn = rendered.rerender;
      });

      expect(await screen.findByText("Servicio temporalmente no disponible")).toBeInTheDocument();
      const retryBtn = screen.getByRole("button", { name: "Reintentar" });
      fireEvent.click(retryBtn);
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/404/i)).not.toBeInTheDocument();

      mocks.useRag.mockReturnValue({
        data: null,
        isLoading: false,
        error: makeApiError("Not found", 404),
        refetch: vi.fn(),
      });

      const params404 = Promise.resolve({ id: "rag-404" });
      await act(async () => {
        rerenderFn(
          <QueryClientProvider client={qc}>
            <Suspense fallback={<div>loading</div>}>
              <RagRoute params={params404} />
            </Suspense>
          </QueryClientProvider>,
        );
      });

      expect(await screen.findByText(/404/i)).toBeInTheDocument();
    });

    it("app/r/[slug]/page.tsx muestra estado recuperable ante statusCode 0 y 404 ante 404", async () => {
      const refetch = vi.fn();
      mocks.useRag.mockReturnValue({
        data: null,
        isLoading: false,
        error: makeApiError("Offline", 0),
        refetch,
      });

      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let rerenderFn!: ReturnType<typeof render>["rerender"];
      await act(async () => {
        const rendered = render(
          <QueryClientProvider client={qc}>
            <Suspense fallback={<div>loading</div>}>
              <RSlugClientPage slug="demo-rag" />
            </Suspense>
          </QueryClientProvider>,
        );
        rerenderFn = rendered.rerender;
      });

      expect(await screen.findByText("Servicio temporalmente no disponible")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
      expect(refetch).toHaveBeenCalledTimes(1);

      mocks.useRag.mockReturnValue({
        data: null,
        isLoading: false,
        error: makeApiError("Not found", 404),
        refetch: vi.fn(),
      });

      await act(async () => {
        rerenderFn(
          <QueryClientProvider client={qc}>
            <Suspense fallback={<div>loading</div>}>
              <RSlugClientPage slug="missing-rag" />
            </Suspense>
          </QueryClientProvider>,
        );
      });

      expect(await screen.findByText(/404/i)).toBeInTheDocument();
    });
  });

  // ── 3. chatStream keep-alive & STREAM_TRUNCATED (D10) ────────────────────
  describe("3. chatStream keep-alive watchdog & truncation detection (D10)", () => {
    it("keep-alive ': ping\\n\\n' reinicia idleTimeoutMs y resuelve limpiamente con event: complete", async () => {
      const encoder = new TextEncoder();
      const timers: ReturnType<typeof setTimeout>[] = [];

      globalThis.fetch = vi.fn().mockImplementation(() => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            timers.push(setTimeout(() => controller.enqueue(encoder.encode(": ping\n\n")), 20));
            timers.push(setTimeout(() => controller.enqueue(encoder.encode(": ping\n\n")), 60));
            timers.push(
              setTimeout(() => {
                controller.enqueue(
                  encoder.encode(
                    'event: token\ndata: {"token":"Hola"}\n\n' +
                      'event: complete\ndata: {"message":"ok","data":{"answer":"Hola"}}\n\n',
                  ),
                );
                controller.close();
              }, 100),
            );
          },
          cancel() {
            timers.forEach((t) => clearTimeout(t));
          },
        });

        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      });

      const tokens: string[] = [];
      const result = await ragService.chatStream(
        "rag-sse",
        { message: "hola" } as never,
        {
          idleTimeoutMs: 80,
          onToken: (tok) => tokens.push(tok),
        },
      );

      timers.forEach((t) => clearTimeout(t));
      expect(tokens).toEqual(["Hola"]);
      expect(result.data.answer).toBe("Hola");
    });

    it("EOF sin event: complete ni data: [DONE] rechaza con err.code === 'STREAM_TRUNCATED'", async () => {
      const encoder = new TextEncoder();
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('event: token\ndata: {"token":"parcial"}\n\n'));
              controller.close();
            },
          }),
          {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          },
        ),
      );

      await expect(
        ragService.chatStream("rag-eof", { message: "hola" } as never, { idleTimeoutMs: 500 }),
      ).rejects.toMatchObject({ code: "STREAM_TRUNCATED" });
    });
  });

  // ── 4. useProviderOptions() (D15) ────────────────────────────────────────
  describe("4. useProviderOptions lazy load & deduplication (D15)", () => {
    it("dispara loadRegistry() perezoso, deduplica llamadas concurrentes y re-renderiza con proveedores dinámicos", async () => {
      const dynamicPayload = {
        providers: [{ value: "dynamic-ai", label: "Dynamic AI" }],
        models: { "dynamic-ai": [{ id: "dyn-1", displayName: "Dyn 1", capabilities: ["chat"], deprecated: false }] },
        embeddingModels: {},
      };

      let resolveFetch!: (res: Response) => void;
      globalThis.fetch = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      );

      const { result } = renderHook(() => ({
        first: useProviderOptions(),
        second: useProviderOptions(),
      }));

      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));

      await act(async () => {
        resolveFetch(
          new Response(JSON.stringify(dynamicPayload), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      });

      await waitFor(() => {
        expect(result.current.first).toEqual([{ value: "dynamic-ai", label: "Dynamic AI" }]);
        expect(result.current.second).toEqual([{ value: "dynamic-ai", label: "Dynamic AI" }]);
      });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });
  });

  // ── 5. app/error.tsx (D14) ───────────────────────────────────────────────
  describe("5. app/error.tsx ChunkLoadError single-reload guard (D14)", () => {
    it("recarga una sola vez guardando marca en sessionStorage y no entra en bucle en el segundo render", () => {
      const reloadSpy = vi.fn();
      Object.defineProperty(window, "location", {
        configurable: true,
        writable: true,
        value: { ...originalLocation, reload: reloadSpy },
      });

      const chunkError = Object.assign(new Error("Loading chunk 42 failed."), {
        name: "ChunkLoadError",
      });
      const reset = vi.fn();

      const { unmount } = render(<AppError error={chunkError} reset={reset} />);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(window.sessionStorage.getItem("solertis_chunk_reload_at")).toBeTruthy();
      unmount();

      // Segundo render con marca ya persistida: anti-bucle
      reloadSpy.mockClear();
      render(<AppError error={chunkError} reset={reset} />);
      expect(reloadSpy).not.toHaveBeenCalled();

      const retryBtn = screen.getByRole("button", { name: "Reintentar" });
      expect(retryBtn).toBeInTheDocument();
      fireEvent.click(retryBtn);
      expect(reset).toHaveBeenCalledTimes(1);
    });
  });
});
