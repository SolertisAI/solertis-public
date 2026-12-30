"use client";

import { useEffect } from "react";

const CHUNK_RELOAD_KEY = "solertis_chunk_reload_at";
const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

function isChunkLoadError(error: Error & { digest?: string }): boolean {
  const name = error?.name ?? "";
  const message = error?.message ?? "";
  return (
    name === "ChunkLoadError" ||
    message.includes("ChunkLoadError") ||
    message.includes("Loading chunk") ||
    message.includes("Failed to fetch dynamically imported module")
  );
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (!isChunkLoadError(error) || typeof window === "undefined") return;
    try {
      const raw = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
      const lastAttempt = raw ? Number(raw) : 0;
      const now = Date.now();
      if (!lastAttempt || Number.isNaN(lastAttempt) || now - lastAttempt > CHUNK_RELOAD_COOLDOWN_MS) {
        window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
        window.location.reload();
      }
    } catch {
      // sessionStorage bloqueado — permanecer en la UI de recuperación
    }
  }, [error]);

  return (
    <html
      lang="es"
      className="dark"
      style={{ backgroundColor: "#050506", color: "#e0e0e0", colorScheme: "dark" }}
    >
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#050506",
          color: "#e0e0e0",
          fontFamily: "'Inter', system-ui, sans-serif",
          padding: "16px",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "440px",
            borderRadius: "8px",
            border: "1px solid rgba(255,255,255,0.12)",
            backgroundColor: "#0f0f12",
            padding: "32px",
            textAlign: "center",
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: "10px",
              fontWeight: 700,
              letterSpacing: "0.15em",
              textTransform: "uppercase",
              color: "#00f2ff",
              fontFamily: "'JetBrains Mono', monospace",
            }}
          >
            SOLERTIS // CRITICAL_ERROR
          </p>
          <h1
            style={{
              marginTop: "12px",
              marginBottom: 0,
              fontSize: "20px",
              fontWeight: 700,
              color: "#ffffff",
            }}
          >
            Error inesperado en la aplicación
          </h1>
          <p
            style={{
              marginTop: "12px",
              marginBottom: 0,
              fontSize: "12px",
              lineHeight: 1.6,
              color: "rgba(255,255,255,0.65)",
            }}
          >
            No pudimos recuperar la interfaz automáticamente. Puedes reintentar o volver al inicio.
          </p>
          {error?.digest && (
            <p
              style={{
                marginTop: "10px",
                marginBottom: 0,
                fontSize: "10px",
                color: "rgba(255,255,255,0.35)",
                fontFamily: "'JetBrains Mono', monospace",
              }}
            >
              Código: {error.digest}
            </p>
          )}
          <div
            style={{
              marginTop: "24px",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "center",
              gap: "12px",
            }}
          >
            <button
              type="button"
              onClick={() => reset()}
              style={{
                cursor: "pointer",
                borderRadius: "4px",
                border: "1px solid rgba(0,242,255,0.5)",
                backgroundColor: "rgba(0,242,255,0.12)",
                color: "#00f2ff",
                padding: "8px 16px",
                fontSize: "12px",
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.08em",
              }}
            >
              Reintentar
            </button>
            <a
              href="/"
              style={{
                display: "inline-block",
                textDecoration: "none",
                borderRadius: "4px",
                border: "1px solid rgba(255,255,255,0.18)",
                color: "rgba(255,255,255,0.8)",
                padding: "8px 16px",
                fontSize: "12px",
                textTransform: "uppercase",
                letterSpacing: "0.08em",
              }}
            >
              Volver al inicio
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
