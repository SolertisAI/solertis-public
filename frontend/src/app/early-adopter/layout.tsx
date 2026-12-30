import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Programa Early Adopter | Solertis",
  description:
    "Apoya el desarrollo de Solertis, una plataforma RAG de código abierto con arquitectura BYODB, y conoce las recompensas del programa Early Adopter.",
  alternates: {
    canonical: "/early-adopter",
  },
  openGraph: {
    title: "Programa Early Adopter | Solertis",
    description:
      "Apoya el desarrollo de Solertis y descubre las ventajas del programa Early Adopter.",
    type: "website",
    url: "/early-adopter",
  },
};

export default function EarlyAdopterLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <>{children}</>;
}
