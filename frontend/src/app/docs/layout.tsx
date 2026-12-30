import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Documentación | Solertis",
  description:
    "Guía técnica y documentación oficial de Solertis: arquitectura BYODB, ingestión semántica, protocolos MCP, evaluación RAGAS y seguridad.",
  alternates: {
    canonical: "/docs",
  },
  openGraph: {
    title: "Documentación | Solertis",
    description:
      "Guía técnica y documentación oficial de Solertis: arquitectura BYODB, ingestión semántica, protocolos MCP y evaluación RAGAS.",
    type: "website",
    url: "/docs",
  },
};

export default function DocsLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <>{children}</>;
}
