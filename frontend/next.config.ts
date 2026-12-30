import type { NextConfig } from "next";

/**
 * CSP — Content-Security-Policy (T11)
 *
 * Tradeoff documentado: se usa 'unsafe-inline' en script-src y style-src porque
 * Next.js inyecta sus scripts de hidratación/RSC inline y el proyecto inyecta
 * CSS crítico inline en `layout.tsx` (replay de Microsoft Clarity) además del
 * loader inline de `ClarityTracker.tsx`. Una CSP con nonce exigiría
 * `middleware.ts` o un custom server (fuera del alcance de T11, que solo toca
 * next.config.ts); queda como mejora post-T11 (mitiga el riesgo de XSS que
 * 'unsafe-inline' deja abierto). 'unsafe-eval' y ws:// se agregan solo en
 * desarrollo (webpack/HMR de `next dev`); `upgrade-insecure-requests` solo en
 * producción para no romper el dev sobre http://localhost:3000.
 *
 * Terceros permitidos:
 * - Microsoft Clarity: www.clarity.ms / static.clarity.ms / scripts.clarity.ms (script),
 *   c.clarity.ms / c.bing.com (beacon img/connect), *.clarity.ms (connect).
 * - Google Fonts: fonts.googleapis.com (style), fonts.gstatic.com (font).
 * - Supabase: *.supabase.co (connect, cliente @supabase/supabase-js; también
 *   img-src para los avatares subidos a Supabase Storage).
 * - Avatares: api.dicebear.com (img-src) — fallback DiceBear cuando no hay
 *   foto subida.
 * - HaveIBeenPwned: api.pwnedpasswords.com (connect-src) — verificación
 *   k-anonymity SHA-1 de contraseñas filtradas en registro (mitigación DT29).
 * - Backend: same-origin vía rewrites ('self'); si NEXT_PUBLIC_API_BASE_URL
 *   apunta a Render directo, su origen se agrega a connect-src.
 */
const isDev = process.env.NODE_ENV !== "production";
const includeSandboxPayPal = isDev || process.env.NEXT_PUBLIC_PAYPAL_ENV !== "live";

const scriptSrc = [
  "'self'",
  "'unsafe-inline'",
  "'wasm-unsafe-eval'",
  "https://www.clarity.ms",
  "https://static.clarity.ms",
  "https://scripts.clarity.ms",
  "https://www.paypal.com",
  ...(includeSandboxPayPal ? ["https://www.sandbox.paypal.com"] : []),
  "https://*.paypalobjects.com",
  "https://cdn.jsdelivr.net",
  "https://huggingface.co",
  "https://*.hf.co",
  "https://*.huggingface.co",
  ...(isDev ? ["'unsafe-eval'"] : []),
].join(" ");

const connectSrc = [
  "'self'",
  "https://*.supabase.co",
  "https://*.clarity.ms",
  "https://c.clarity.ms",
  "https://www.paypal.com",
  "https://*.paypal.com",
  "https://*.paypalobjects.com",
  "https://huggingface.co",
  "https://*.hf.co",
  "https://*.huggingface.co",
  "https://cdn.jsdelivr.net",
  "https://api.pwnedpasswords.com",
  ...(isDev ? ["ws://localhost:*"] : []),
];

if (process.env.NEXT_PUBLIC_API_BASE_URL) {
  try {
    const apiOrigin = new URL(
      process.env.NEXT_PUBLIC_API_BASE_URL.replace(/\/$/, "")
    ).origin;
    if (apiOrigin && !connectSrc.includes(apiOrigin)) connectSrc.push(apiOrigin);
  } catch {
    // Env malformado: se ignora; el fallback same-origin ('self') sigue cubierto.
  }
}

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  `script-src ${scriptSrc}`,
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://c.clarity.ms https://c.bing.com https://api.dicebear.com https://*.supabase.co https://*.paypal.com https://*.paypalobjects.com",
  `connect-src ${connectSrc.join(" ")}`,
  `frame-src 'self' https://www.paypal.com ${includeSandboxPayPal ? "https://www.sandbox.paypal.com " : ""}https://*.paypal.com`,
  "frame-ancestors 'none'",
  "form-action 'self'",
  "object-src 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: false,
  serverExternalPackages: ["sharp", "onnxruntime-node"],
  turbopack: {},
  webpack(config, { isServer }) {
    config.resolve = config.resolve || {};
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      "sharp$": false,
      "onnxruntime-node$": false,
    };
    if (!isServer) {
      config.resolve.fallback = {
        ...(config.resolve.fallback || {}),
        fs: false,
        path: false,
        crypto: false,
      };
    }
    return config;
  },
  async rewrites() {
    const backendBase = process.env.NEXT_PUBLIC_API_BASE_URL
      ? process.env.NEXT_PUBLIC_API_BASE_URL.replace(/\/api\/?$/, "")
      : "http://localhost:5000";
    return [
      {
        source: "/v1/:path*",
        destination: `${backendBase}/v1/:path*`,
      },
      {
        source: "/api/:path*",
        destination: `${backendBase}/api/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains; preload",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
