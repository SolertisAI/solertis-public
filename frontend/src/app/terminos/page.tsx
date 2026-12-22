"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/context/LanguageContext";
import {
  ArrowLeft,
  FileText,
  Shield,
  Search,
  Copy,
  Check,
  ChevronRight,
  Sparkles,
  Printer,
  Scale,
  Lock,
  Cpu,
  Coins,
  AlertTriangle,
  BookOpen,
  ArrowUp,
  ExternalLink,
  Zap,
  Globe,
  UserCheck,
  CheckCircle2,
  Server
} from "lucide-react";

interface TocSection {
  id: string;
  number: string;
  titleKey: string;
  category: "general" | "content" | "privacy" | "legal" | "dpa";
  icon?: React.ElementType;
}

const SECTIONS: TocSection[] = [
  { id: "sec-1", number: "01", titleKey: "terms.section.service", category: "general", icon: Globe },
  { id: "sec-2", number: "02", titleKey: "terms.section.acceptance", category: "general", icon: UserCheck },
  { id: "sec-3", number: "03", titleKey: "terms.section.eligibility", category: "general", icon: CheckCircle2 },
  { id: "sec-4", number: "04", titleKey: "terms.section.accounts", category: "general", icon: Lock },
  { id: "sec-5", number: "05", titleKey: "terms.section.content", category: "content", icon: FileText },
  { id: "sec-6", number: "06", titleKey: "terms.section.ip", category: "content", icon: BookOpen },
  { id: "sec-7", number: "07", titleKey: "terms.section.aiContent", category: "content", icon: Cpu },
  { id: "sec-8", number: "08", titleKey: "terms.section.privacy", category: "privacy", icon: Shield },
  { id: "sec-9", number: "09", titleKey: "terms.section.payments", category: "privacy", icon: Coins },
  { id: "sec-10", number: "10", titleKey: "terms.section.prohibited", category: "privacy", icon: AlertTriangle },
  { id: "sec-11", number: "11", titleKey: "terms.section.suspension", category: "legal", icon: Scale },
  { id: "sec-12", number: "12", titleKey: "terms.section.liability", category: "legal", icon: Shield },
  { id: "sec-13", number: "13", titleKey: "terms.section.indemnity", category: "legal", icon: Scale },
  { id: "sec-14", number: "14", titleKey: "terms.section.disputes", category: "legal", icon: Scale },
  { id: "sec-15", number: "15", titleKey: "terms.section.jurisdiction", category: "legal", icon: Globe },
  { id: "sec-16", number: "16", titleKey: "terms.section.ccpa", category: "legal", icon: Lock },
  { id: "sec-17", number: "17", titleKey: "terms.section.dpa", category: "legal", icon: Shield },
  { id: "sec-18", number: "18", titleKey: "terms.section.contact", category: "legal", icon: FileText },
  { id: "dpa-1", number: "DPA-1", titleKey: "terms.section.dpaDef", category: "dpa", icon: Shield },
  { id: "dpa-2", number: "DPA-2", titleKey: "terms.section.dpaObj", category: "dpa", icon: Shield },
  { id: "dpa-3", number: "DPA-3", titleKey: "terms.section.dpaObl", category: "dpa", icon: Shield },
  { id: "dpa-4", number: "DPA-4", titleKey: "terms.section.dpaSub", category: "dpa", icon: Cpu },
  { id: "dpa-5", number: "DPA-5", titleKey: "terms.section.dpaTrans", category: "dpa", icon: Globe },
  { id: "dpa-6", number: "DPA-6", titleKey: "terms.section.dpaBreach", category: "dpa", icon: AlertTriangle },
  { id: "dpa-7", number: "DPA-7", titleKey: "terms.section.dpaDelete", category: "dpa", icon: Shield },
  { id: "dpa-8", number: "DPA-8", titleKey: "terms.section.dpaLiability", category: "dpa", icon: Scale },
];

export default function TerminosPage() {
  const router = useRouter();
  const { t } = useLanguage();
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSection, setActiveSection] = useState("sec-1");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showBackToTop, setShowBackToTop] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setShowBackToTop(window.scrollY > 400);

      const sectionElements = SECTIONS.map((sec) => document.getElementById(sec.id)).filter(Boolean);
      for (const el of sectionElements) {
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= 180 && rect.bottom >= 100) {
          setActiveSection(el.id);
          break;
        }
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const scrollToSection = (id: string) => {
    setActiveSection(id);
    const element = document.getElementById(id);
    if (element) {
      const yOffset = -100;
      const y = element.getBoundingClientRect().top + window.pageYOffset + yOffset;
      window.scrollTo({ top: y, behavior: "smooth" });
    }
  };

  const handleCopyLink = (id: string) => {
    const url = `${window.location.origin}${window.location.pathname}#${id}`;
    navigator.clipboard.writeText(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const filteredSections = SECTIONS.filter(
    (sec) =>
      t(sec.titleKey).toLowerCase().includes(searchQuery.toLowerCase()) ||
      sec.number.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="dot-background relative min-h-screen bg-[#050506] text-[var(--text-main)] scanlines">
      {/* Background ambient glow highlights */}
      <div className="fixed top-0 left-1/4 h-[500px] w-[500px] -translate-x-1/2 rounded-full bg-[var(--accent-cyan)]/10 blur-[160px] pointer-events-none" />
      <div className="fixed bottom-10 right-10 h-[450px] w-[450px] rounded-full bg-[var(--accent-violet)]/10 blur-[150px] pointer-events-none" />
      <div className="fixed top-1/2 left-3/4 h-[350px] w-[350px] rounded-full bg-[var(--accent-green)]/5 blur-[140px] pointer-events-none" />

      {/* Sticky Full-Width Header */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#050506]/95 backdrop-blur-xl">
        <div className="w-full px-4 sm:px-6 md:px-10 lg:px-14 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <button
              onClick={() => router.back()}
              className="flex items-center gap-2 px-3 py-1.5 rounded border border-white/10 bg-white/5 text-xs uppercase tracking-widest text-white/70 hover:text-[var(--accent-cyan)] hover:border-[var(--accent-cyan)]/40 hover:bg-[var(--accent-cyan)]/10 mono transition-all group shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5 group-hover:-translate-x-0.5 transition-transform" />
              <span className="hidden sm:inline">{t("terms.back")}</span>
            </button>
            <div className="h-4 w-px bg-white/10 shrink-0" />
            <div className="flex items-center gap-2 truncate">
              <FileText className="h-4 w-4 text-[var(--accent-cyan)] shrink-0" />
              <span className="mono text-xs font-bold uppercase tracking-wider text-white truncate">
                {t("terms.title")}
              </span>
              <span className="hidden md:inline-flex items-center gap-1 ml-2 px-2 py-0.5 rounded text-[10px] font-mono bg-[var(--accent-cyan)]/10 border border-[var(--accent-cyan)]/30 text-[var(--accent-cyan)]">
                v2.5 Final
              </span>
            </div>
          </div>

          {/* Quick Search & Actions */}
          <div className="flex items-center gap-3">
            <div className="relative hidden md:block w-64 lg:w-80">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-white/40" />
              <input
                type="text"
                placeholder={t("terms.searchPlaceholder")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded border border-white/10 bg-[#0a0a0d] pl-9 pr-3 py-1.5 text-xs text-white placeholder-white/40 focus:border-[var(--accent-cyan)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-cyan)] mono"
              />
            </div>
            <button
              onClick={() => window.print()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/10 bg-white/5 text-xs text-white/60 hover:text-white hover:border-white/20 transition-all mono shrink-0"
              title={t("terms.print")}
            >
              <Printer className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">{t("terms.print")}</span>
            </button>
            <button
              onClick={() => scrollToSection("sec-17")}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded border border-[var(--accent-violet)]/40 bg-[var(--accent-violet)]/10 text-xs font-semibold text-[var(--accent-violet)] hover:bg-[var(--accent-violet)]/20 transition-all mono shrink-0"
            >
              <Shield className="h-3.5 w-3.5" />
              <span>{t("terms.viewDpa")}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section - Full Screen Width */}
      <section className="relative w-full border-b border-white/10 bg-gradient-to-b from-[#0a0a0e] via-[#050506] to-[#050506] px-4 sm:px-6 md:px-10 lg:px-14 py-12 md:py-16 overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-[var(--accent-cyan)]/5 rounded-full blur-3xl pointer-events-none" />
        <div className="w-full max-w-[1800px] mx-auto">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-8">
            <div className="max-w-4xl space-y-4">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/10 text-[var(--accent-cyan)] text-xs mono tracking-wider uppercase">
                <Sparkles className="h-3.5 w-3.5" />
                {t("terms.heroBadge")}
              </div>
              <h1 className="pixel-clean text-2xl sm:text-3xl md:text-5xl lg:text-6xl font-bold tracking-wider text-white leading-tight">
                {t("terms.heroTitle")}
              </h1>
              <p className="text-sm md:text-base text-white/70 leading-relaxed font-sans max-w-3xl">
                {t("terms.heroSubtitle")}
              </p>
            </div>

            {/* Metadata Badges */}
            <div className="flex flex-wrap lg:flex-col gap-3 shrink-0">
              <div className="flex items-center gap-2 px-3 py-2 rounded border border-white/10 bg-[#0f0f14]/80 backdrop-blur-md mono text-xs">
                <span className="text-white/40">{t("terms.lastUpdated")}</span>
                <span className="font-bold text-[var(--accent-cyan)]">Agosto 2026</span>
              </div>
              <div className="flex items-center gap-2 px-3 py-2 rounded border border-white/10 bg-[#0f0f14]/80 backdrop-blur-md mono text-xs">
                <span className="text-white/40">{t("terms.coverage")}</span>
                <span className="font-bold text-[var(--accent-green)]">{t("terms.coverageValue")}</span>
              </div>
              <div className="flex items-center gap-2 px-3 py-2 rounded border border-white/10 bg-[#0f0f14]/80 backdrop-blur-md mono text-xs">
                <span className="text-white/40">{t("terms.legalVersion")}</span>
                <span className="font-bold text-[var(--accent-violet)]">v2.5 Final</span>
              </div>
            </div>
          </div>

          {/* Search bar on mobile */}
          <div className="mt-8 md:hidden relative w-full">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-white/40" />
            <input
              type="text"
              placeholder={t("terms.mobileSearchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded border border-white/15 bg-[#0a0a0d] pl-10 pr-4 py-2.5 text-sm text-white placeholder-white/40 focus:border-[var(--accent-cyan)] focus:outline-none mono"
            />
          </div>
        </div>
      </section>

      {/* Main Full-Screen Layout */}
      <div className="w-full max-w-[1800px] mx-auto px-4 sm:px-6 md:px-10 lg:px-14 py-8 md:py-12">
        <div className="flex flex-col lg:flex-row gap-8 lg:gap-12">
          {/* Left Column: Interactive Table of Contents Sidebar */}
          <aside className="w-full lg:w-80 shrink-0">
            <div className="lg:sticky lg:top-24 rounded-lg border border-white/10 bg-[#0c0c10]/90 p-4 md:p-5 backdrop-blur-xl shadow-2xl space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-white/10">
                <div className="flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-[var(--accent-cyan)]" />
                  <span className="mono text-xs font-bold uppercase tracking-widest text-white">
                    {t("terms.tocTitle")}
                  </span>
                </div>
                <span className="mono text-[10px] px-2 py-0.5 rounded bg-white/10 text-white/60">
                  {filteredSections.length} de {SECTIONS.length}
                </span>
              </div>

              {/* TOC Section List */}
              <nav className="space-y-1 max-h-[65vh] overflow-y-auto cyber-scroll pr-1">
                {filteredSections.map((sec) => {
                  const isActive = activeSection === sec.id;
                  const isDpa = sec.category === "dpa";
                  return (
                    <button
                      key={sec.id}
                      onClick={() => scrollToSection(sec.id)}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded text-left transition-all group ${
                        isActive
                          ? isDpa
                            ? "bg-[var(--accent-violet)]/15 text-[var(--accent-violet)] border-l-2 border-[var(--accent-violet)] font-semibold"
                            : "bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)] border-l-2 border-[var(--accent-cyan)] font-semibold"
                          : "text-white/60 hover:text-white hover:bg-white/5"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`mono text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                            isDpa
                              ? "bg-[var(--accent-violet)]/20 text-[var(--accent-violet)]"
                              : "bg-white/10 text-white/50 group-hover:text-white"
                          }`}
                        >
                          {sec.number}
                        </span>
                        <span className="text-xs truncate font-sans">{t(sec.titleKey)}</span>
                      </div>
                      <ChevronRight
                        className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                          isActive
                            ? "translate-x-0.5 text-current opacity-100"
                            : "opacity-0 group-hover:opacity-50"
                        }`}
                      />
                    </button>
                  );
                })}
              </nav>

              {/* Quick Jump Box */}
              <div className="pt-3 border-t border-white/10 flex items-center justify-between text-xs mono text-white/50">
                <span>{t("terms.tocNeedDpa")}</span>
                <button
                  onClick={() => scrollToSection("dpa-1")}
                  className="text-[var(--accent-violet)] hover:underline flex items-center gap-1 font-bold"
                >
                  {t("terms.tocGoToDpa")} <ChevronRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          </aside>

          {/* Right Column: Full-Width Content Stream */}
          <main className="flex-1 min-w-0 space-y-8 md:space-y-12">
            {/* Disclaimer Bar */}
            <div className="relative overflow-hidden rounded-lg border border-[var(--accent-cyan)]/30 bg-gradient-to-r from-[var(--accent-cyan)]/10 via-[#0a0a0f] to-[var(--accent-violet)]/10 p-4 md:p-6 backdrop-blur-md">
              <div className="flex items-start gap-4">
                <Shield className="h-6 w-6 text-[var(--accent-cyan)] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="mono text-xs font-bold uppercase tracking-wider text-[var(--accent-cyan)]">
                    {t("terms.legalNotice")}
                  </h3>
                  <p className="text-xs md:text-sm text-white/80 leading-relaxed font-sans">
                    {t("terms.legalNoticeDesc")}
                  </p>
                </div>
              </div>
            </div>

            {/* SECTIONS LIST */}
            <div className="space-y-6 md:space-y-8">
              {/* 1. Objeto */}
              <SectionCard
                id="sec-1"
                number="01"
                title={t("terms.section.service")}
                badge={t("terms.badge.definition")}
                icon={Globe}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  Solertis es una plataforma distribuida que actúa exclusivamente como un{" "}
                  <strong className="text-white font-semibold">
                    indexador pasivo, API Gateway y marketplace de intermediación técnica
                  </strong>{" "}
                  para vincular creadores, desarrolladores y consumidores de conocimiento. La plataforma permite publicar, evaluar, contribuir y consumir nodos RAG (recuperación aumentada con generación) y herramientas de protocolo MCP (Model Context Protocol Nodes).
                </p>
                <p className="mt-3">
                  Solertis no aloja de forma centralizada los contenidos externos ni ejerce control editorial sobre las bases de datos de conocimiento de Neo4j o Pinecone provistas por los usuarios bajo el modelo <strong className="text-white">BYODB (Bring Your Own Database)</strong>, ni sobre los servidores HTTP de herramientas MCP registradas por la comunidad.
                </p>
              </SectionCard>

              {/* 2. Aceptación */}
              <SectionCard
                id="sec-2"
                number="02"
                title={t("terms.section.acceptance")}
                badge={t("terms.badge.consent")}
                icon={UserCheck}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>Los usuarios aceptan estos términos al realizar cualquiera de las siguientes acciones:</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 my-4">
                  {[
                    "Crear una cuenta en la plataforma",
                    "Iniciar sesión en el servicio o probar herramientas MCP",
                    "Publicar nodos RAG o conectar instancias BYODB",
                    "Aceptar cualquier botón, checkbox o acción equivalente"
                  ].map((item, idx) => (
                    <div
                      key={idx}
                      className="flex items-center gap-2.5 p-3 rounded border border-white/10 bg-white/5 text-xs text-white/90"
                    >
                      <CheckCircle2 className="h-4 w-4 text-[var(--accent-green)] shrink-0" />
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
                <p>
                  El consentimiento debe ser informado, explícito y verificable. En el caso de usuarios menores de edad, el acceso debe estar restringido o condicionado a la autorización de un tutor o representante legal.
                </p>
              </SectionCard>

              {/* 3. Elegibilidad */}
              <SectionCard
                id="sec-3"
                number="03"
                title={t("terms.section.eligibility")}
                badge={t("terms.badge.requirements")}
                icon={CheckCircle2}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>Para utilizar el servicio de Solertis, el usuario debe cumplir estrictamente con los siguientes requisitos:</p>
                <ul className="mt-3 space-y-2 text-white/80">
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-cyan)] font-mono">•</span>
                    <span>Ser mayor de edad conforme a la legislación de su país o contar con autorización legal de su representante.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-cyan)] font-mono">•</span>
                    <span>Proporcionar información veraz, exacta y actualizada durante el registro.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-cyan)] font-mono">•</span>
                    <span>Cumplir con las leyes y normativas aplicables en la jurisdicción desde donde accede al servicio.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-cyan)] font-mono">•</span>
                    <span>No utilizar la plataforma para actividades ilícitas, engañosas, abusivas, destructivas o fraudulentas.</span>
                  </li>
                </ul>
              </SectionCard>

              {/* 4. Cuentas */}
              <SectionCard
                id="sec-4"
                number="04"
                title={t("terms.section.accounts")}
                badge={t("terms.badge.security")}
                icon={Lock}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>El usuario mantiene el control absoluto y es plenamente responsable de su cuenta:</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 my-4">
                  <div className="p-4 rounded border border-white/10 bg-[#0c0c10] space-y-2">
                    <h4 className="mono text-xs font-bold text-[var(--accent-cyan)] uppercase">Responsabilidades del Titular</h4>
                    <p className="text-xs text-white/70 leading-relaxed">
                      Mantener la confidencialidad de sus credenciales JWT y claves de API de terceros (BYODB), utilizar su cuenta de manera personal e intransferible, y notificar inmediatamente a la plataforma cualquier acceso no autorizado.
                    </p>
                  </div>
                  <div className="p-4 rounded border border-white/10 bg-[#0c0c10] space-y-2">
                    <h4 className="mono text-xs font-bold text-[var(--accent-red)] uppercase">Facultad de Suspensión</h4>
                    <p className="text-xs text-white/70 leading-relaxed">
                      La plataforma podrá suspender o eliminar cuentas de forma preventiva o definitiva ante sospechas de fraude, vulneración de seguridad, abuso del Gateway o incumplimiento grave de estos términos.
                    </p>
                  </div>
                </div>
              </SectionCard>

              {/* 5. Contenidos y Atribución */}
              <SectionCard
                id="sec-5"
                number="05"
                title={t("terms.section.content")}
                badge={t("terms.badge.rights")}
                icon={FileText}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  El usuario conserva la titularidad de todos los contenidos, documentos y bases de conocimiento que suba o genere en la plataforma, salvo que acepte expresamente ceder otros derechos.
                </p>
                <p className="mt-3">
                  Las contribuciones comunitarias y datos ingeridos preservan atributos de atribución implícita de autoría (<code className="text-[var(--accent-cyan)] font-mono">contributor_id</code>, <code className="text-[var(--accent-cyan)] font-mono">contribution_id</code>). El usuario comprende y acepta que el sistema ejecuta procesos automatizados de evaluación de calidad (RAGAS) y poda de grafos (<em className="text-white">graph pruning</em>), eliminando vectores o nodos con rendimiento nulo o rechazo recurrente (<code className="text-white font-mono">frequency_level = -1</code>).
                </p>
              </SectionCard>

              {/* 6. Propiedad Intelectual y DMCA */}
              <SectionCard
                id="sec-6"
                number="06"
                title={t("terms.section.ip")}
                badge={t("terms.badge.property")}
                icon={BookOpen}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  La plataforma, su diseño, código fuente, componentes visuales, marcas, logotipos, interfaces, documentación, modelos y algoritmos propios son propiedad exclusiva de Solertis o de sus licenciantes.
                </p>
                <div className="mt-4 p-4 rounded border border-white/10 bg-[#0a0a0f] space-y-2">
                  <h4 className="mono text-xs font-bold text-[var(--accent-cyan)] uppercase">Procedimiento DMCA / Retiro de Contenido (Notice & Takedown)</h4>
                  <p className="text-xs text-white/70 leading-relaxed">
                    Si usted considera que algún contenido indexado viola sus derechos de autor, puede enviar una notificación formal a nuestro contacto legal especificando: (i) firma del titular o representante, (ii) obra protegida reclamada, (iii) ubicación del contenido infractor, y (iv) declaración bajo pena de perjurio de veracidad.
                  </p>
                </div>
              </SectionCard>

              {/* 7. Contenido IA y MCP Gateway - Highlight Banner */}
              <SectionCard
                id="sec-7"
                number="07"
                title={t("terms.section.aiContent")}
                badge={t("terms.badge.ai")}
                icon={Cpu}
                highlight
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <div className="mb-4 rounded border border-[var(--accent-red)]/40 bg-[var(--accent-red)]/10 p-4 md:p-5">
                  <div className="flex items-center gap-2 mb-2">
                    <AlertTriangle className="h-5 w-5 text-[var(--accent-red)]" />
                    <span className="mono text-xs font-bold uppercase tracking-wider text-[var(--accent-red)]">
                      Aviso sobre Inteligencia Artificial y Gateway MCP Nodes
                    </span>
                  </div>
                  <p className="text-xs md:text-sm text-white/90 leading-relaxed font-sans">
                    La plataforma procesa consultas mediante modelos LLM automatizados y enruta solicitudes a herramientas MCP externas a través del endpoint <code className="font-mono text-white">POST /api/mcp/:id/invoke</code>. Solertis actúa como pasarela proxy con control de tasas de consumo y no garantiza ni se responsabiliza por las respuestas, contenido, disponibilidad ni estabilidad de servidores HTTP remotos gestionados por terceros.
                  </p>
                </div>

                <p>El usuario reconoce expresamente que:</p>
                <ul className="mt-3 space-y-2 text-white/80">
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-amber)] font-mono">•</span>
                    <span>Las respuestas de IA son herramientas asistenciales y pueden contener imprecisiones o alucinaciones.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-amber)] font-mono">•</span>
                    <span>Las herramientas MCP externas son ejecutadas en infraestructura del creador del nodo MCP bajo su propia responsabilidad.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-amber)] font-mono">•</span>
                    <span>El usuario debe validar de manera independiente cualquier respuesta antes de tomar decisiones técnicas o legales.</span>
                  </li>
                </ul>
              </SectionCard>

              {/* 8. Privacidad, Telemetría e Inventario Exhaustivo de Datos */}
              <SectionCard
                id="sec-8"
                number="08"
                title={t("terms.section.privacy")}
                badge={t("terms.badge.privacy")}
                icon={Shield}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  En Solertis estamos comprometidos con la transparencia absoluta sobre la información que recopilamos, procesamos y almacenamos. El usuario acepta el tratamiento de sus datos conforme a los principios de privacidad desde el diseño, minimización de datos y seguridad criptográfica.
                </p>

                <p className="mt-3">
                  A continuación se detalla la <strong>matriz exhaustiva y sin omisiones de todos los datos recopilados</strong> en la plataforma, abarcando la base de datos relacional Supabase PostgreSQL, credenciales cifradas con AES-256-GCM, almacenamiento en navegador (LocalStorage y Cookies) y la analítica visual de sesiones mediante <strong>Microsoft Clarity</strong> (cuyo desenmascarado visual se restringe exclusivamente a zonas públicas como la landing page y la documentación):
                </p>

                {/* Data Inventory Matrix Table */}
                <div className="mt-6 overflow-x-auto rounded-lg border border-white/10 bg-[#08080c] shadow-2xl">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-white/10 bg-white/5 mono text-[11px] uppercase tracking-wider text-[var(--accent-cyan)]">
                        <th className="py-3 px-4 font-bold">Categoría de Datos</th>
                        <th className="py-3 px-4 font-bold">Campos y Elementos Recopilados</th>
                        <th className="py-3 px-4 font-bold">Almacenamiento & Cifrado</th>
                        <th className="py-3 px-4 font-bold">Finalidad Técnica / Legítima</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 font-sans text-white/80 leading-relaxed">
                      {/* Category 1 */}
                      <tr className="hover:bg-white/[0.02] transition-colors">
                        <td className="py-3.5 px-4 font-mono font-semibold text-white shrink-0">
                          <span className="inline-flex items-center gap-1 text-[var(--accent-cyan)]">
                            01. Identidad y Perfil
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          <code className="text-white font-mono text-[11px]">id (UUID)</code>, correo electrónico (<code className="text-white font-mono text-[11px]">email</code>), nombre de usuario (<code className="text-white font-mono text-[11px]">username</code>), titular público (<code className="text-white font-mono text-[11px]">headline</code>), biografía (<code className="text-white font-mono text-[11px]">bio</code>), ubicación, sitio web, estilo/semilla/URL de avatar, rol preferido (<code className="text-white font-mono text-[11px]">preferred_role</code>), pronombres, habilidades, redes sociales (GitHub, Twitter, LinkedIn), puntuación de confianza (<code className="text-white font-mono text-[11px]">trust_score</code>) y saldo de créditos.
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-white/70">
                          Supabase PostgreSQL (<code className="text-[var(--accent-cyan)]">public.users</code>) · Cifrado TLS en tránsito + RLS activo.
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          Gestión de cuentas, autenticación JWT, control de acceso por roles (RBAC) y acreditación pública de autoría de nodos y contribuciones.
                        </td>
                      </tr>

                      {/* Category 2 */}
                      <tr className="hover:bg-white/[0.02] transition-colors">
                        <td className="py-3.5 px-4 font-mono font-semibold text-white shrink-0">
                          <span className="inline-flex items-center gap-1 text-[var(--accent-cyan)]">
                            02. Credenciales y API Keys
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          Claves API de consumo del Gateway (<code className="text-white font-mono text-[11px]">sk-rag-xxxxxxxx</code>), nombre del proveedor de IA (<code className="text-white font-mono text-[11px]">provider_name</code>), claves de API de LLMs externas (<code className="text-white font-mono text-[11px]">provider_api_key_encrypted</code>), y credenciales de conexión BYODB del usuario (<code className="text-white font-mono text-[11px]">pinecone_api_key_enc</code>, host de Pinecone, URI/usuario/<code className="text-white font-mono text-[11px]">neo4j_password_enc</code> de Neo4j y cadenas de conexión SQL <code className="text-white font-mono text-[11px]">connection_string_enc</code>).
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-white/70">
                          Supabase PostgreSQL (<code className="text-[var(--accent-cyan)]">consumer_api_keys</code>, <code className="text-[var(--accent-cyan)]">rag_configs</code>) · <strong className="text-[var(--accent-green)]">Cifrado simétrico AES-256-GCM en reposo</strong>.
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          Autenticación del API Gateway, orquestación del protocolo MCP Proxy sin custodia de claves LLM centralizadas e ingesta remota BYODB.
                        </td>
                      </tr>

                      {/* Category 3 */}
                      <tr className="hover:bg-white/[0.02] transition-colors">
                        <td className="py-3.5 px-4 font-mono font-semibold text-white shrink-0">
                          <span className="inline-flex items-center gap-1 text-[var(--accent-cyan)]">
                            03. Documentos e Ingesta BYODB
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          Nombres de archivo subidos (PDF, MD, TXT), tamaño, metadatos, plantillas Jinja, conceptos clave (<code className="text-white font-mono text-[11px]">concepts</code>), índices de credibilidad, fragmentos de texto (*chunks*), vectores de *embeddings* numéricos y nodos/relaciones del grafo de conocimiento relacional.
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-white/70">
                          Supabase PostgreSQL (<code className="text-[var(--accent-cyan)]">data_sources</code>, <code className="text-[var(--accent-cyan)]">job_queue</code>), Pinecone Vector DB y Neo4j DB.
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          Procesamiento de fuentes RAG, generación de embeddings vectoriales, consultas semánticas y construcción distribuida de grafos de conocimiento.
                        </td>
                      </tr>

                      {/* Category 4 */}
                      <tr className="hover:bg-white/[0.02] transition-colors">
                        <td className="py-3.5 px-4 font-mono font-semibold text-white shrink-0">
                          <span className="inline-flex items-center gap-1 text-[var(--accent-cyan)]">
                            04. Logs de Gateway MCP y RAG
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          <code className="text-white font-mono text-[11px]">caller_user_id</code>, <code className="text-white font-mono text-[11px]">caller_rag_id</code>, ID del nodo MCP, argumentos JSON de entrada (<code className="text-white font-mono text-[11px]">input_json</code>), respuesta devuelta (<code className="text-white font-mono text-[11px]">output_json</code>), estado de ejecución, latencia (<code className="text-white font-mono text-[11px]">duration_ms</code>), mensajes de error, montos cobrados y desglose de comisiones.
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-white/70">
                          Supabase PostgreSQL (<code className="text-[var(--accent-cyan)]">public.mcp_usage_log</code>) · Retención auditable.
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          Auditoría técnica del API Gateway, control de límites de consumo, cálculo de facturación, resolución de garantías de Escrow y pago a creadores.
                        </td>
                      </tr>

                      {/* Category 5 */}
                      <tr className="hover:bg-white/[0.02] transition-colors">
                        <td className="py-3.5 px-4 font-mono font-semibold text-white shrink-0">
                          <span className="inline-flex items-center gap-1 text-[var(--accent-cyan)]">
                            05. Transacciones Financieras y Escrow
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          Historial de movimientos de saldo (<code className="text-white font-mono text-[11px]">transactions</code>: depósitos, consumos, recompensas, retiros, comisiones), retenciones temporales en garantía atómica (<code className="text-white font-mono text-[11px]">escrow_holds</code>), timestamps de expiración, claves de idempotencia (<code className="text-white font-mono text-[11px]">idempotency_key</code>) e historial de donaciones.
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-white/70">
                          Supabase PostgreSQL (<code className="text-[var(--accent-cyan)]">transactions</code>, <code className="text-[var(--accent-cyan)]">escrow_holds</code>, <code className="text-[var(--accent-cyan)]">user_monthly_revenue</code>).
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          Ledger financiero inmutable, liquidación transparente con reembolso automático en Escrow ante fallas de red y cumplimiento contable.
                        </td>
                      </tr>

                      {/* Category 6 */}
                      <tr className="hover:bg-white/[0.02] transition-colors">
                        <td className="py-3.5 px-4 font-mono font-semibold text-white shrink-0">
                          <span className="inline-flex items-center gap-1 text-[var(--accent-cyan)]">
                            06. RLHF, Campañas y Comunidad
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          Correcciones JSON aportadas por especialistas (<code className="text-white font-mono text-[11px]">contributions</code>), métricas de mejora RAGAS (<code className="text-white font-mono text-[11px]">delta_q</code>), publicaciones en foros (<code className="text-white font-mono text-[11px]">discussions</code>), comentarios, votos comunitarios, scripts compartidos e insignias ganadas (<code className="text-white font-mono text-[11px]">user_badges</code>).
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-white/70">
                          Supabase PostgreSQL (<code className="text-[var(--accent-cyan)]">contributions</code>, <code className="text-[var(--accent-cyan)]">campaigns</code>, <code className="text-[var(--accent-cyan)]">discussions</code>, <code className="text-[var(--accent-cyan)]">user_badges</code>).
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          Evaluación continua de calidad RAGAS, alineación de modelos con retroalimentación humana (RLHF), foros de discusión e insignias de exención de comisiones.
                        </td>
                      </tr>

                      {/* Category 7 */}
                      <tr className="hover:bg-white/[0.02] transition-colors">
                        <td className="py-3.5 px-4 font-mono font-semibold text-white shrink-0">
                          <span className="inline-flex items-center gap-1 text-[var(--accent-cyan)]">
                            07. Navegador (LocalStorage / Cookies) y Telemetría
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          LocalStorage: token JWT (<code className="text-white font-mono text-[11px]">solertis_token</code>), modo de vista (<code className="text-white font-mono text-[11px]">solertis.workspace_mode</code>), idioma (<code className="text-white font-mono text-[11px]">solertis_lang</code>), borrador de wizard RAG, timer Early Adopter y votos en roadmap. Cookie: estado de barra lateral (<code className="text-white font-mono text-[11px]">SIDEBAR_STATE</code>). Telemetría: grabaciones UX y mapas de calor con <strong>Microsoft Clarity</strong>.
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-white/70">
                          Almacenamiento Local del Navegador del Cliente (LocalStorage & Cookie) + Infraestructura de Microsoft Clarity.
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          Persistencia de sesión, retención de preferencias de usuario, almacenamiento de borradores locales sin enviar al servidor y análisis analítico de experiencia de usuario UX.
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="mt-4 p-4 rounded border border-[var(--accent-cyan)]/20 bg-[#0a0a0f] space-y-2 text-xs text-white/80">
                  <h4 className="mono text-xs font-bold text-[var(--accent-cyan)] uppercase">Garantías Criptográficas y No Venta de Datos</h4>
                  <p>
                    Solertis <strong className="text-white">NO VENDE, alquila ni comercializa datos personales ni contenidos ingeridos con ninguna entidad externa</strong>. Todas las credenciales sensibles (claves API de OpenAI/Anthropic y contraseñas de bases de conocimiento) son almacenadas de forma cifrada mediante el estándar industrial <strong>AES-256-GCM</strong>.
                  </p>
                </div>
              </SectionCard>


              {/* 9. Pagos, Escrow, Créditos de Prueba y Donaciones */}
              <SectionCard
                id="sec-9"
                number="09"
                title={t("terms.section.payments")}
                badge={t("terms.badge.finance")}
                icon={Coins}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <div className="p-4 mb-4 rounded border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/10">
                  <h4 className="mono text-xs font-bold text-[var(--accent-cyan)] uppercase">Regla de Convertibilidad Diferida (Fase Early Adopter - 6 Meses)</h4>
                  <p className="text-xs text-white/90 leading-relaxed mt-1">
                    Durante los primeros <strong className="text-white">6 meses (180 días)</strong> correspondientes a la fase de prueba Early Adopter (con 0% de comisiones de plataforma), las 100 monedas de regalo por registro y los saldos ficticios de prueba ($200/$500) operan exclusivamente como <strong className="text-white">créditos virtuales internos no retirables ni convertibles a dinero real</strong> para testeo del protocolo.
                  </p>
                  <p className="text-xs text-white/90 leading-relaxed mt-2">
                    <strong className="text-[var(--accent-green)]">Convertibilidad Post-6 Meses:</strong> Una vez finalizada la fase de prueba de 6 meses, las ganancias, créditos y recompensas acumuladas por uso y contribución a la red <strong className="text-white">serán plenamente convertibles y retirables a dinero fiduciario real</strong> conforme al esquema comercial y pasarelas de liquidación vigentes de la plataforma.
                  </p>
                </div>

                <p>Respecto a la mecánica de transacciones y donaciones:</p>
                <ul className="mt-3 space-y-2 text-white/80">
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-cyan)] font-mono">•</span>
                    <span>
                      <strong className="text-white">Donaciones Reales:</strong> Los aportes voluntarios a través de pasarelas como Ko-fi, Cafecito o tarjeta directa constituyen donaciones reales para sostener el proyecto. Durante esta etapa de prueba, todo el dinero aportado —incluidas las donaciones— se reseteará a cero al concluir la fase Early Adopter de 6 meses; únicamente las insignias obtenidas se conservan en tu perfil.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-[var(--accent-cyan)] font-mono">•</span>
                    <span>
                      <strong className="text-white">Garantía Atómica (Escrow):</strong> Las llamadas a nodos RAG y herramientas MCP retienen fondos temporalmente en garantía en el backend (<code className="font-mono text-white">atomic_mcp_charge</code>). Si una invocación falla por errores de red ajenos a la plataforma, se ejecuta un reembolso atómico automático.
                    </span>
                  </li>
                </ul>
              </SectionCard>

              {/* 10. Conducta Prohibida */}
              <SectionCard
                id="sec-10"
                number="10"
                title={t("terms.section.prohibited")}
                badge={t("terms.badge.restrictions")}
                icon={AlertTriangle}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>Queda estrictamente prohibido a cualquier usuario:</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 my-4">
                  {[
                    "Actividades ilícitas o violaciones de ley",
                    "Intentos de vulnerar la seguridad del Gateway",
                    "Inyección de malware, virus o scripts maliciosos",
                    "Extracción automatizada no autorizada (scraping)",
                    "Registrar endpoints MCP de red privada / SSRF",
                    "Manipular rankings, métricas o recompensas"
                  ].map((item, idx) => (
                    <div
                      key={idx}
                      className="flex items-center gap-2 p-3 rounded border border-[var(--accent-red)]/20 bg-[var(--accent-red)]/5 text-xs text-white/90"
                    >
                      <span className="text-[var(--accent-red)] font-bold font-mono">✕</span>
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
              </SectionCard>

              {/* 11-15 Legal Standard */}
              <SectionCard
                id="sec-11"
                number="11"
                title={t("terms.section.suspension")}
                badge={t("terms.badge.termination")}
                icon={Scale}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  La plataforma podrá suspender o rescindir el acceso del usuario ante incumplimiento de estos términos, fraudes o imperativos legales. El ejercicio del derecho de supresión de datos o Derecho al Olvido se ejecutará de forma definitiva mediante la <strong className="text-white">anonimización irreversible</strong> de la información identificable del perfil en Supabase PostgreSQL, preservando la integridad histórica de auditorías, escrow y transacciones de la red.
                </p>
              </SectionCard>

              <SectionCard
                id="sec-12"
                number="12"
                title={t("terms.section.liability")}
                badge={t("terms.badge.liability")}
                icon={Shield}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  En la medida permitida por la ley aplicable, Solertis no será responsable por daños indirectos, lucros cesantes, pérdidas de datos, fallos de conectividad en servidores MCP externos ni interrupciones del servicio derivados del uso de la plataforma.
                </p>
              </SectionCard>

              <SectionCard
                id="sec-13"
                number="13"
                title={t("terms.section.indemnity")}
                badge={t("terms.badge.guarantee")}
                icon={Scale}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  El usuario acuerda eximir de responsabilidad e indemnizar a Solertis y a su equipo ante cualquier reclamación, multa o costo legal que surja de la violación de estos términos o del uso indebido del servicio o de sus nodos MCP conectables.
                </p>
              </SectionCard>

              <SectionCard
                id="sec-14"
                number="14"
                title={t("terms.section.disputes")}
                badge={t("terms.badge.arbitration")}
                icon={Scale}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  Las disputas se resolverán prioritariamente mediante negociación directa y de buena fe. De no alcanzarse un acuerdo, se someterán a arbitraje confidencial y vinculante, renunciando a acciones colectivas en la medida permitida por ley.
                </p>
              </SectionCard>

              <SectionCard
                id="sec-15"
                number="15"
                title={t("terms.section.jurisdiction")}
                badge={t("terms.badge.jurisdiction")}
                icon={Globe}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  Estos Términos se rigen e interpretan conforme a las leyes de la jurisdicción de constitución de la empresa, respetando las normas imperativas de protección al consumidor.
                </p>
              </SectionCard>

              {/* 16. CCPA */}
              <SectionCard
                id="sec-16"
                number="16"
                title={t("terms.section.ccpa")}
                badge="CCPA Compliance"
                icon={Lock}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>Para residentes del Estado de California (EE. UU.):</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 my-3">
                  <div className="p-3 rounded border border-white/10 bg-white/5">
                    <span className="mono text-xs font-bold text-[var(--accent-cyan)]">Derecho a Saber:</span>
                    <p className="text-xs text-white/70 mt-1">Solicitar informe detallado de datos recopilados.</p>
                  </div>
                  <div className="p-3 rounded border border-white/10 bg-white/5">
                    <span className="mono text-xs font-bold text-[var(--accent-cyan)]">Derecho a Eliminar:</span>
                    <p className="text-xs text-white/70 mt-1">Solicitar la supresión completa de sus datos personales.</p>
                  </div>
                  <div className="p-3 rounded border border-white/10 bg-white/5">
                    <span className="mono text-xs font-bold text-[var(--accent-green)]">No Venta de Datos:</span>
                    <p className="text-xs text-white/70 mt-1">Solertis NO VENDE ni comercializa datos personales.</p>
                  </div>
                  <div className="p-3 rounded border border-white/10 bg-white/5">
                    <span className="mono text-xs font-bold text-[var(--accent-violet)]">No Discriminación:</span>
                    <p className="text-xs text-white/70 mt-1">Trato idéntico al ejercer sus derechos legales.</p>
                  </div>
                </div>
              </SectionCard>

              {/* 17. DPA Summary */}
              <SectionCard
                id="sec-17"
                number="17"
                title={t("terms.section.dpa")}
                badge="DPA Standard"
                icon={Shield}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  Al utilizar Solertis para indexar o procesar contenidos con datos personales de terceros, el usuario actúa como{" "}
                  <strong className="text-white">Controlador de Datos</strong> y la plataforma como{" "}
                  <strong className="text-white">Procesador de Datos</strong>. Las cláusulas detalladas del DPA se especifican en la sección siguiente.
                </p>
              </SectionCard>

              {/* 18. Contacto */}
              <SectionCard
                id="sec-18"
                number="18"
                title={t("terms.section.contact")}
                badge={t("terms.badge.contact")}
                icon={FileText}
                copiedId={copiedId}
                onCopy={handleCopyLink}
              >
                <p>
                  Para ejercer derechos de privacidad, consultar sobre estos términos o notificar incidentes, los usuarios pueden comunicarse mediante los canales oficiales habilitados en la plataforma.
                </p>
              </SectionCard>
            </div>

            {/* SECCIÓN DPA COMPLETA Y DETALLADA */}
            <div className="mt-16 pt-12 border-t-2 border-[var(--accent-violet)]/40 space-y-8">
              <div className="flex items-center gap-3">
                <Shield className="h-7 w-7 text-[var(--accent-violet)]" />
                <div>
                  <h2 className="pixel-clean text-xl sm:text-2xl lg:text-3xl font-bold tracking-wider text-[var(--accent-violet)]">
                    {t("terms.dpaTitle")}
                  </h2>
                  <p className="mono text-xs uppercase tracking-widest text-white/40 mt-1">
                    {t("terms.dpaSubtitle")}
                  </p>
                </div>
              </div>

              <div className="space-y-6">
                <SectionCard
                  id="dpa-1"
                  number="DPA-1"
                  title={t("terms.section.dpaDef")}
                  badge={t("terms.badge.dpaConcepts")}
                  icon={Shield}
                  isDpa
                  copiedId={copiedId}
                  onCopy={handleCopyLink}
                >
                  <ul className="space-y-2 text-white/80">
                    <li>• <strong className="text-white">Datos Personales:</strong> Información relativa a una persona física identificada o identificable cargada a la plataforma.</li>
                    <li>• <strong className="text-white">Controlador:</strong> El usuario que determina fines y medios del tratamiento.</li>
                    <li>• <strong className="text-white">Procesador:</strong> La plataforma Solertis, que trata datos por cuenta del Controlador.</li>
                    <li>• <strong className="text-white">Sub-procesador:</strong> Terceros contratados para asistir en la prestación técnica del servicio.</li>
                  </ul>
                </SectionCard>

                <SectionCard
                  id="dpa-2"
                  number="DPA-2"
                  title={t("terms.section.dpaObj")}
                  badge={t("terms.badge.scope")}
                  icon={Shield}
                  isDpa
                  copiedId={copiedId}
                  onCopy={handleCopyLink}
                >
                  <p>
                    El Procesador tratará los datos personales únicamente para prestar los servicios contratados (indexación, almacenamiento vectorial en Pinecone, grafos en Neo4j, invocación de MCP Nodes y consultas con LLMs). No utilizará los datos para otros fines sin autorización documental.
                  </p>
                </SectionCard>

                <SectionCard
                  id="dpa-3"
                  number="DPA-3"
                  title={t("terms.section.dpaObl")}
                  badge={t("terms.badge.obligations")}
                  icon={Shield}
                  isDpa
                  copiedId={copiedId}
                  onCopy={handleCopyLink}
                >
                  <ol className="list-decimal space-y-2 pl-5 text-white/80">
                    <li>Tratar datos siguiendo únicamente instrucciones del Controlador.</li>
                    <li>Garantizar el compromiso de confidencialidad del personal autorizado.</li>
                    <li>Aplicar medidas de seguridad técnicas y organizativas adecuadas (cifrado en reposo AES-256-GCM y en tránsito TLS).</li>
                    <li>Asistir al Controlador en el cumplimiento de derechos de los titulares.</li>
                  </ol>
                </SectionCard>

                {/* Sub-processors Matrix Table */}
                <SectionCard
                  id="dpa-4"
                  number="DPA-4"
                  title={t("terms.section.dpaSub")}
                  badge={t("terms.badge.infrastructure")}
                  icon={Cpu}
                  isDpa
                  copiedId={copiedId}
                  onCopy={handleCopyLink}
                >
                  <p className="mb-4">El Controlador autoriza la contratación de los siguientes sub-procesadores para el funcionamiento del sistema:</p>
                  <div className="overflow-x-auto rounded border border-white/10 bg-[#0a0a0d]">
                    <table className="w-full text-left border-collapse text-xs mono">
                      <thead>
                        <tr className="border-b border-white/10 bg-white/5">
                          <th className="py-3 px-4 text-white/60 font-bold uppercase">Sub-procesador</th>
                          <th className="py-3 px-4 text-white/60 font-bold uppercase">Función Principal</th>
                          <th className="py-3 px-4 text-white/60 font-bold uppercase">Ubicación</th>
                          <th className="py-3 px-4 text-white/60 font-bold uppercase">Estado</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 text-white/80 font-sans">
                        <tr>
                          <td className="py-3 px-4 font-mono font-semibold text-[var(--accent-cyan)]">Supabase Inc.</td>
                          <td className="py-3 px-4">Base de datos PostgreSQL y Autenticación</td>
                          <td className="py-3 px-4">EE. UU. / AWS</td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-[var(--accent-green)]/10 text-[var(--accent-green)] font-mono">
                              Activo
                            </span>
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 px-4 font-mono font-semibold text-[var(--accent-cyan)]">Pinecone Systems Inc.</td>
                          <td className="py-3 px-4">Base de datos Vectorial de embeddings</td>
                          <td className="py-3 px-4">EE. UU.</td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-[var(--accent-green)]/10 text-[var(--accent-green)] font-mono">
                              Activo
                            </span>
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 px-4 font-mono font-semibold text-[var(--accent-cyan)]">Neo4j Technology</td>
                          <td className="py-3 px-4">Base de datos de Grafos de conocimiento</td>
                          <td className="py-3 px-4">Nube Global (GCP / AWS)</td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-[var(--accent-green)]/10 text-[var(--accent-green)] font-mono">
                              Activo
                            </span>
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 px-4 font-mono font-semibold text-[var(--accent-cyan)]">OpenAI / Anthropic / DeepSeek / Google Gemini</td>
                          <td className="py-3 px-4">Inferencia y modelos LLM de lenguaje y embeddings</td>
                          <td className="py-3 px-4">EE. UU. / Global</td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-[var(--accent-green)]/10 text-[var(--accent-green)] font-mono">
                              Activo
                            </span>
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 px-4 font-mono font-semibold text-[var(--accent-cyan)]">Microsoft Corporation</td>
                          <td className="py-3 px-4">Microsoft Clarity - Telemetría y analítica de uso UX</td>
                          <td className="py-3 px-4">EE. UU.</td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-[var(--accent-green)]/10 text-[var(--accent-green)] font-mono">
                              Activo
                            </span>
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 px-4 font-mono font-semibold text-[var(--accent-cyan)]">Render Services Inc.</td>
                          <td className="py-3 px-4">Alojamiento de Aplicación Web y Servidor API Backend</td>
                          <td className="py-3 px-4">EE. UU. / AWS</td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-[var(--accent-green)]/10 text-[var(--accent-green)] font-mono">
                              Activo
                            </span>
                          </td>
                        </tr>
                        <tr>
                          <td className="py-3 px-4 font-mono font-semibold text-[var(--accent-cyan)]">Servidores HTTP de MCP Nodes de Terceros</td>
                          <td className="py-3 px-4">Ejecución remota de herramientas del protocolo MCP registradas por la comunidad</td>
                          <td className="py-3 px-4">Definida por el creador del nodo MCP</td>
                          <td className="py-3 px-4">
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-[var(--accent-green)]/10 text-[var(--accent-green)] font-mono">
                              Activo
                            </span>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </SectionCard>

                <SectionCard
                  id="dpa-5"
                  number="DPA-5"
                  title={t("terms.section.dpaTrans")}
                  badge={t("terms.badge.international")}
                  icon={Globe}
                  isDpa
                  copiedId={copiedId}
                  onCopy={handleCopyLink}
                >
                  <p>
                    En caso de transferencias de datos fuera del Espacio Económico Europeo (EEE), el Procesador garantiza la adopción de Cláusulas Contractuales Tipo (SCCs) aprobadas por la Comisión Europea.
                  </p>
                </SectionCard>

                <SectionCard
                  id="dpa-6"
                  number="DPA-6"
                  title={t("terms.section.dpaBreach")}
                  badge={t("terms.badge.incidents")}
                  icon={AlertTriangle}
                  isDpa
                  copiedId={copiedId}
                  onCopy={handleCopyLink}
                >
                  <p>
                    Cualquier violación o incidente de seguridad sobre datos personales será notificado al Controlador dentro de las <strong className="text-white">48 horas</strong> posteriores a su detección.
                  </p>
                </SectionCard>

                <SectionCard
                  id="dpa-7"
                  number="DPA-7"
                  title={t("terms.section.dpaDelete")}
                  badge={t("terms.badge.deletion")}
                  icon={Shield}
                  isDpa
                  copiedId={copiedId}
                  onCopy={handleCopyLink}
                >
                  <p>
                    Finalizada la prestación del servicio, el Procesador eliminará o devolverá los datos personales al Controlador mediante anonimización irreversible en la base de datos relacional, destruyendo copias existentes salvo exigencia legal de conservación.
                  </p>
                </SectionCard>

                <SectionCard
                  id="dpa-8"
                  number="DPA-8"
                  title={t("terms.section.dpaLiability")}
                  badge={t("terms.badge.legalFramework")}
                  icon={Scale}
                  isDpa
                  copiedId={copiedId}
                  onCopy={handleCopyLink}
                >
                  <p>
                    La responsabilidad derivada del DPA estará regida por los límites pactados en los Términos y Condiciones generales, sin perjuicio de la legislación imperativa de protección de datos.
                  </p>
                </SectionCard>
              </div>
            </div>

            {/* Footer Disclaimer Banner */}
            <div className="mt-12 rounded-lg border border-white/10 bg-[#0a0a0e] p-6 md:p-8 text-center space-y-3">
              <p className="mono text-xs uppercase tracking-widest text-white/50">
                {t("terms.acceptanceBinding")}
              </p>
              <p className="text-xs md:text-sm text-white/70 max-w-3xl mx-auto leading-relaxed">
                {t("terms.acceptanceBindingDesc")}
              </p>
              <div className="pt-2 flex items-center justify-center gap-4 text-xs mono text-[var(--accent-cyan)]">
                <span>© 2026 Solertis Technologies</span>
                <span>•</span>
                <span>{t("terms.rightsReserved")}</span>
              </div>
            </div>
          </main>
        </div>
      </div>

      {/* Floating Back to Top Button */}
      {showBackToTop && (
        <button
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          className="fixed bottom-6 right-6 z-40 p-3 rounded-full border border-[var(--accent-cyan)]/40 bg-[#050506]/90 text-[var(--accent-cyan)] shadow-2xl backdrop-blur-md hover:bg-[var(--accent-cyan)] hover:text-black transition-all group"
          title={t("terms.backToTop")}
        >
          <ArrowUp className="h-5 w-5 group-hover:-translate-y-0.5 transition-transform" />
        </button>
      )}
    </div>
  );
}

// Reusable Aesthetic Section Card Component
interface SectionCardProps {
  id: string;
  number: string;
  title: string;
  badge: string;
  icon: React.ElementType;
  children: React.ReactNode;
  highlight?: boolean;
  isDpa?: boolean;
  copiedId: string | null;
  onCopy: (id: string) => void;
}

function SectionCard({
  id,
  number,
  title,
  badge,
  icon: Icon,
  children,
  highlight = false,
  isDpa = false,
  copiedId,
  onCopy
}: SectionCardProps) {
  const { t } = useLanguage();
  const isCopied = copiedId === id;

  return (
    <section
      id={id}
      className={`group relative rounded-lg border transition-all duration-300 backdrop-blur-md p-6 md:p-8 ${
        highlight
          ? "border-[var(--accent-red)]/40 bg-[#120a0d]/90 shadow-[0_0_30px_rgba(255,42,109,0.1)]"
          : isDpa
          ? "border-[var(--accent-violet)]/30 bg-[#0d0914]/80 hover:border-[var(--accent-violet)]/60"
          : "border-white/10 bg-[#0c0c10]/90 hover:border-[var(--accent-cyan)]/40 hover:shadow-[0_0_30px_rgba(0,242,255,0.05)]"
      }`}
    >
      {/* Top Accent Line */}
      <div
        className={`absolute top-0 left-6 right-6 h-px ${
          highlight
            ? "bg-gradient-to-r from-transparent via-[var(--accent-red)] to-transparent opacity-80"
            : isDpa
            ? "bg-gradient-to-r from-transparent via-[var(--accent-violet)] to-transparent opacity-60"
            : "bg-gradient-to-r from-transparent via-[var(--accent-cyan)] to-transparent opacity-40 group-hover:opacity-100"
        } transition-opacity`}
      />

      {/* Header of Card */}
      <div className="flex items-start justify-between gap-4 mb-4 pb-3 border-b border-white/5">
        <div className="flex items-center gap-3 flex-wrap">
          <div
            className={`p-2 rounded border ${
              highlight
                ? "border-[var(--accent-red)]/30 bg-[var(--accent-red)]/10 text-[var(--accent-red)]"
                : isDpa
                ? "border-[var(--accent-violet)]/30 bg-[var(--accent-violet)]/10 text-[var(--accent-violet)]"
                : "border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/10 text-[var(--accent-cyan)]"
            }`}
          >
            <Icon className="h-4 w-4" />
          </div>

          <h3
            className={`mono text-sm sm:text-base font-bold uppercase tracking-wider ${
              highlight
                ? "text-[var(--accent-red)]"
                : isDpa
                ? "text-[var(--accent-violet)]"
                : "text-[var(--accent-cyan)]"
            }`}
          >
            {title}
          </h3>
        </div>

        <div className="flex items-center gap-2">
          <span className="mono text-[10px] px-2 py-0.5 rounded border border-white/10 bg-white/5 text-white/50 uppercase tracking-widest hidden sm:inline">
            {badge}
          </span>
          <button
            onClick={() => onCopy(id)}
            className="p-1.5 rounded border border-white/10 bg-white/5 text-white/40 hover:text-white hover:border-white/20 transition-all text-xs"
            title={t("terms.copyLink")}
          >
            {isCopied ? (
              <Check className="h-3.5 w-3.5 text-[var(--accent-green)]" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Body Content */}
      <div className="text-xs sm:text-sm leading-relaxed md:leading-loose text-white/75 space-y-3 font-sans">
        {children}
      </div>
    </section>
  );
}
