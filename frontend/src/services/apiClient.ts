/**
 * SOLERTIS — API client.
 *
 * Single entry point for all backend calls. Components should NEVER call
 * `fetch()` directly — they import a function from one of the service
 * modules (`authService`, `ragService`, `contributionService`,
 * `walletService`) which internally uses this client.
 *
 * === Wiring with the Express backend ===
 * The backend exposes everything under `/api/*`. During development the
 * Next.js dev server runs on port 3000 and the Express backend on a
 * different port (e.g. 4000). To keep things simple, the frontend talks
 * to the backend via the `NEXT_PUBLIC_API_BASE_URL` env var. If unset,
 * we fall back to `/api` (same origin), which is what you'd use in
 * production behind a reverse proxy.
 *
 * === Auth ===
 * The brain.cortex context uses Keycloak OIDC. The frontend should obtain
 * a JWT from Keycloak (see `src/auth/keycloak.ts`) and store it in
 * localStorage. This client automatically injects it as
 * `Authorization: Bearer <token>` on every request.
 *
 * If Keycloak is offline, the backend falls back to a sandbox/simulated
 * JWT — that logic lives on the server, not here.
 */

import type { ApiError } from "@/types/api";

/** Base URL for the Express backend. No trailing slash. */
export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, "") ?? "/api";

/** Legacy localStorage key (never persisted anymore — DT10 HttpOnly cookies). */
export const JWT_STORAGE_KEY = "solertis.jwt";

/** Ephemeral in-memory token cache (never stored in localStorage). */
let inMemoryJwt: string | null = null;

export function getJwt(): string | null {
  return inMemoryJwt;
}

export function setJwt(token: string | null): void {
  inMemoryJwt = token;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(JWT_STORAGE_KEY);
    } catch {
      /* ignore localStorage access errors */
    }
  }
}

/**
 * Sincroniza el access_token con el backend para que establezca la cookie
 * `HttpOnly; Secure; SameSite=Strict` (`solertis_session` — DT10).
 */
export async function syncAuthSession(
  accessToken: string,
  expiresIn?: number,
): Promise<void> {
  setJwt(accessToken);
  const url = new URL(
    `${API_BASE_URL}/auth/session`,
    typeof window !== "undefined" ? window.location.origin : "http://localhost",
  );
  await fetch(url.toString(), {
    method: "POST",
    credentials: "include",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      access_token: accessToken,
      ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
    }),
  });
}

/**
 * Limpia la sesión y la cookie `HttpOnly` (`solertis_session`) en el backend (DT10).
 */
export async function clearAuthSession(): Promise<void> {
  setJwt(null);
  const url = new URL(
    `${API_BASE_URL}/auth/session`,
    typeof window !== "undefined" ? window.location.origin : "http://localhost",
  );
  await fetch(url.toString(), {
    method: "DELETE",
    credentials: "include",
    headers: {
      Accept: "application/json",
    },
  });
}

/** Generates a UUID v4 idempotency key (uses crypto.randomUUID with safe fallback). */
export function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**Thrown when the backend returns a non-2xx status. */
export class ApiRequestError extends Error {
  statusCode: number;
  path: string;
  timestamp: string;
  code?: string;
  currentVersion?: number;

  constructor(err: ApiError & { code?: string; current_version?: number }) {
    super(err.message);
    this.name = "ApiRequestError";
    this.statusCode = err.statusCode;
    this.path = err.path;
    this.timestamp = err.timestamp;
    this.code = err.code;
    this.currentVersion = err.current_version;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Query params, automatically URL-encoded. */
  query?: Record<string, string | number | boolean | undefined>;
  /** Override auth header (rare; mostly for login). */
  authToken?: string;
  /** Set to true to skip the Authorization header entirely. */
  skipAuth?: boolean;
  /** Abort signal for cancellation. */
  signal?: AbortSignal;
  /** Custom request timeout in milliseconds (default: 30000ms). */
  timeoutMs?: number;
  /** Custom headers to merge. */
  headers?: Record<string, string>;
}

/**
 * Low-level request helper. Always returns parsed JSON or throws
 * `ApiRequestError` with the backend's standard error shape.
 */
export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const {
    method = "GET",
    body,
    query,
    authToken,
    skipAuth = false,
    signal,
  } = options;

  // Build URL with query params.
  const url = new URL(
    `${API_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`,
    typeof window !== "undefined" ? window.location.origin : "http://localhost",
  );
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
  }

  // Headers.
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  if (options.headers) {
    Object.assign(headers, options.headers);
  }

  if (!skipAuth) {
    const token = authToken ?? getJwt();
    if (token) headers["Authorization"] = `Bearer ${token}`;
  }

  // Execute with timeout to prevent hanging.
  let res: Response;
  try {
    const effectiveTimeout = options.timeoutMs ?? (options.signal ? undefined : 30000);
    // Fase 2: combinar `options.signal` (cancelación) con el timeout vía AbortSignal.any.
    const timeoutSignal = effectiveTimeout ? AbortSignal.timeout(effectiveTimeout) : undefined;
    const abortSignal =
      options.signal && timeoutSignal
        ? (AbortSignal as any).any?.([options.signal, timeoutSignal]) ?? options.signal
        : options.signal || timeoutSignal;
    res = await fetch(url.toString(), {
      method,
      credentials: "include",
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: abortSignal,
    });
  } catch (err) {
    // Network error / CORS / server unreachable.
    throw new ApiRequestError({
      message:
        err instanceof Error
          ? err.message
          : "Network error: no se pudo conectar al backend",
      error: "NETWORK_ERROR",
      mensaje: "Error de red: no se pudo conectar al backend",
      statusCode: 0,
      timestamp: new Date().toISOString(),
      path,
    });
  }

  // Parse. The backend always returns JSON (even on error) per errorHandler.js.
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new ApiRequestError({
      message: `Respuesta inesperada del servidor (status ${res.status})`,
      error: "NON_JSON_RESPONSE",
      mensaje: "Respuesta inesperada del servidor",
      statusCode: res.status,
      timestamp: new Date().toISOString(),
      path,
    });
  }

  const json = await res.json();

  if (!res.ok) {
    // Backend uses the standard error shape from errorHandler.js, or { error, code, current_version } on 409.
    const errBody = json as Partial<ApiError> & {
      code?: string;
      current_version?: number;
    };
    throw new ApiRequestError({
      message:
        errBody.message ||
        errBody.error ||
        errBody.mensaje ||
        `HTTP ${res.status}`,
      error: errBody.error || "API_ERROR",
      mensaje:
        errBody.mensaje ||
        errBody.message ||
        errBody.error ||
        `HTTP ${res.status}`,
      statusCode: errBody.statusCode ?? res.status,
      timestamp: errBody.timestamp || new Date().toISOString(),
      path: errBody.path || path,
      code: errBody.code,
      current_version: errBody.current_version,
    });
  }

  return json as T;
}
