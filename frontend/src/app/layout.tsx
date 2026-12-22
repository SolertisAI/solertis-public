import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Silkscreen } from "next/font/google";
import "./globals.css";
import { Toaster as SonnerToaster } from "@/components/ui/sonner";
import { Providers } from "@/context/Providers";
import { ClarityTracker } from "@/components/landing/ClarityTracker";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  display: "swap",
});

const silkscreen = Silkscreen({
  variable: "--font-silkscreen",
  weight: ["400", "700"],
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "SOLERTIS — Protocolo de Red",
  description:
    "Plataforma RAG de código abierto con arquitectura BYODB + Thin Platform + Gatekeeping. Busca, contribuye y despliega redes de datos semánticas.",
  keywords: [
    "Solertis",
    "RAG",
    "BYODB",
    "Neo4j",
    "Cyberpunk",
    "Retrieval-Augmented Generation",
    "Open Source",
  ],
  authors: [{ name: "Fidel Ernesto Lozada A." }],
  icons: {
    icon: [
      { url: "/logo.svg?v=3", type: "image/svg+xml" },
      { url: "/icon.png?v=3", type: "image/png" },
      { url: "/favicon.ico?v=3" },
    ],
    shortcut: "/logo.svg?v=3",
    apple: "/icon.png?v=3",
  },
  openGraph: {
    title: "SOLERTIS — Protocolo de Red",
    description: "Plataforma RAG de código abierto · BYODB + Thin Platform",
    siteName: "SOLERTIS",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="es"
      suppressHydrationWarning
      className="dark"
      style={{ backgroundColor: "#050506", color: "#e0e0e0", colorScheme: "dark" }}
    >
      <head>
        <link rel="icon" type="image/svg+xml" href="/logo.svg?v=3" />
        <link rel="icon" type="image/png" href="/icon.png?v=3" />
        <link rel="shortcut icon" href="/favicon.ico?v=3" />
        <link rel="apple-touch-icon" href="/icon.png?v=3" />
        {/* Google Fonts CDN Links Fallback para Microsoft Clarity Replay */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=JetBrains+Mono:wght@400;700&family=Silkscreen:wght@400;700&display=swap"
        />

        {/* Estilos Críticos Inyectados Inline para garantizar que Clarity Replay tenga tokens y fondo oscuro */}
        <style
          data-clarity-critical="true"
          dangerouslySetInnerHTML={{
            __html: `
              :root {
                --bg-deep: #050506 !important;
                --bg-card: #0f0f12 !important;
                --bg-node: rgba(20, 20, 25, 0.85) !important;
                --accent-cyan: #00f2ff !important;
                --text-main: #e0e0e0 !important;
                --text-dim: #666666 !important;
                --line: #1f1f24 !important;
              }
              html, body {
                background-color: #050506 !important;
                color: #e0e0e0 !important;
                font-family: 'Inter', system-ui, sans-serif;
              }
              .pixel, .pixel-3d, .pixel-clean {
                font-family: 'Silkscreen', monospace;
              }
              .mono {
                font-family: 'JetBrains Mono', monospace;
              }
              .dot-background {
                background-image: radial-gradient(circle, #1a1a1a 1px, transparent 1px) !important;
                background-size: 30px 30px !important;
              }
            `,
          }}
        />
      </head>
      <body
        className={`${inter.variable} ${jetbrainsMono.variable} ${silkscreen.variable} antialiased`}
        style={{ backgroundColor: "#050506", color: "#e0e0e0", margin: 0, minHeight: "100vh" }}
        suppressHydrationWarning
      >
        <Providers>
          <ClarityTracker />
          {children}
          <SonnerToaster
            position="bottom-right"
            theme="dark"
            toastOptions={{
              style: {
                background: "#0f0f12",
                border: "1px solid #1f1f24",
                color: "#e0e0e0",
                fontFamily: "var(--font-jetbrains-mono), monospace",
              },
            }}
          />
        </Providers>
      </body>
    </html>
  );
}

