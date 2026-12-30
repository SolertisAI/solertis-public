"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  Search,
  Database,
  Cpu,
  ShieldCheck,
  Zap,
  Terminal,
  FileText,
  ChevronRight,
  ChevronDown,
  Code2,
  Sparkles,
  CheckCircle2,
  ExternalLink,
  ThumbsUp,
  ThumbsDown,
  Layers,
  Network,
  Globe,
  Coins,
  Users,
  Target,
  Sliders,
  Upload,
  Settings,
  DollarSign,
  HelpCircle,
  Award,
  FileCheck,
  Info,
  Key,
  MessageSquare,
  GitFork,
  FileCode,
  Share2,
  AlertCircle,
  Flame,
  BarChart3,
  Vote,
  TrendingUp,
} from "lucide-react";
import { ClarityTracker, trackClarityEvent } from "@/components/landing/ClarityTracker";
import { submitDocsFeedback } from "@/services/docsService";
import { Footer } from "@/components/openrag/Footer";
import { useLanguage } from "@/context/LanguageContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { LanguageToggle } from "@/components/ui/LanguageToggle";

export default function DocumentationPage() {
  const [activeSection, setActiveSection] = useState("introduccion");
  const [searchQuery, setSearchQuery] = useState("");
  const [feedbackGiven, setFeedbackGiven] = useState<boolean | null>(null);
  const [mounted, setMounted] = useState(false);
  const { t } = useLanguage();
  const { requireAuth } = useGuestGuard();

  // Estado de Votación para Futuras Actualizaciones (Comienza con 0 votos reales)
  const [votes, setVotes] = useState<Record<string, number>>({
    item1: 0, // Criptomonedas Estables
    item2: 0, // MCP Nodes para Evaluación
    item3: 0, // Aprendizaje Continuo
    item5: 0, // LLMs Fine-Tuneados
  });
  const [userVote, setUserVote] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
    if (typeof window !== "undefined") {
      const savedUserVote = localStorage.getItem("solertis_future_user_vote");
      const savedVotes = localStorage.getItem("solertis_future_votes_counts");
      if (savedUserVote && savedUserVote !== "item4") {
        setUserVote(savedUserVote);
      } else if (savedUserVote === "item4") {
        localStorage.removeItem("solertis_future_user_vote");
      }
      if (savedVotes) {
        try {
          const parsed = JSON.parse(savedVotes);
          delete parsed.item4;
          // Si los votos guardados provenían de la simulación anterior, reiniciar a 0
          if (parsed.item1 > 100 || parsed.item2 > 100) {
            localStorage.removeItem("solertis_future_votes_counts");
          } else {
            setVotes(parsed);
          }
        } catch (e) {
          // fallback
        }
      }
    }
  }, []);

  const handleVote = (itemId: string) => {
    setVotes((prevVotes) => {
      const newVotes = { ...prevVotes };
      let newUserVote: string | null = itemId;

      if (userVote === itemId) {
        // Cancelar voto
        newVotes[itemId] = Math.max(0, (newVotes[itemId] || 0) - 1);
        newUserVote = null;
      } else {
        // Cambiar o agregar nuevo voto
        if (userVote && newVotes[userVote]) {
          newVotes[userVote] = Math.max(0, newVotes[userVote] - 1);
        }
        newVotes[itemId] = (newVotes[itemId] || 0) + 1;
      }

      if (typeof window !== "undefined") {
        if (newUserVote) {
          localStorage.setItem("solertis_future_user_vote", newUserVote);
        } else {
          localStorage.removeItem("solertis_future_user_vote");
        }
        localStorage.setItem("solertis_future_votes_counts", JSON.stringify(newVotes));
      }

      setUserVote(newUserVote);
      trackClarityEvent(`vote_future_update_${itemId}`);
      return newVotes;
    });
  };

  const totalVotesCount = Object.values(votes).reduce((acc, curr) => acc + curr, 0);
  const leaderEntry = Object.entries(votes).reduce<[string, number]>(
    (max, [id, count]) => (count > max[1] ? [id, count] : max),
    ["", 0]
  );
  const leaderId = leaderEntry[1] > 0 ? leaderEntry[0] : null;

  // Estado para controlar qué categorías del sidebar están desplegadas (acordeón)
  const [openCategories, setOpenCategories] = useState<Record<string, boolean>>({
    "primeros-pasos": true,
    "vistas-usuario": true,
    "guia-desarrollador": true,
    "vision-proyecto": true,
  });

  // Estado para acordeón desplegable interno de "Creación de Nodos RAG" (11 Etapas)
  const [openNodeSteps, setOpenNodeSteps] = useState<Record<string, boolean>>({
    step1: true,
    step2: false,
    step3: false,
    step4: false,
    step5: false,
    step6: false,
    step7: false,
    step8: false,
    step9: false,
    step10: false,
    step11: false,
  });

  // Estado para acordeón desplegable interno de "Crear MCP"
  const [openMcpSteps, setOpenMcpSteps] = useState<Record<string, boolean>>({
    mcpStep1: true,
    mcpStep2: false,
  });

  const toggleCategory = (categoryName: string) => {
    setOpenCategories((prev) => ({
      ...prev,
      [categoryName]: !prev[categoryName],
    }));
  };

  const toggleNodeStep = (stepKey: string) => {
    setOpenNodeSteps((prev) => ({
      ...prev,
      [stepKey]: !prev[stepKey],
    }));
  };

  const toggleMcpStep = (stepKey: string) => {
    setOpenMcpSteps((prev) => ({
      ...prev,
      [stepKey]: !prev[stepKey],
    }));
  };

  const docNavItems = [
    {
      id: "primeros-pasos",
      category: t("docs.cat.primerosPasos"),
      items: [
        { id: "introduccion", label: t("docs.nav.introduccion"), icon: BookOpen },
        { id: "economia-interna", label: t("docs.nav.economia"), icon: Coins },
        { id: "campanas-experto", label: t("docs.nav.campanas-experto"), icon: Award },
        { id: "que-es-rag-node", label: t("docs.nav.que-es-rag-node"), icon: HelpCircle },
      ],
    },
    {
      id: "vistas-usuario",
      category: t("docs.cat.vistasUsuario"),
      items: [
        { id: "vista-tecnica", label: t("docs.nav.vista-tecnica"), icon: Terminal },
        { id: "vista-contribuidor", label: t("docs.nav.vista-contribuidor"), icon: Users },
        { id: "vista-consumidor", label: t("docs.nav.vista-consumidor"), icon: Globe },
      ],
    },
    {
      id: "guia-desarrollador",
      category: t("docs.cat.guiaDesarrollador"),
      items: [
        { id: "crear-nodo", label: t("docs.nav.crear-nodo"), icon: Database },
        { id: "crear-mcp", label: t("docs.nav.crear-mcp"), icon: Network },
        { id: "benchmarks-comunitarios", label: t("docs.nav.benchmarks"), icon: Target },
        { id: "ragas-metrics", label: t("docs.nav.ragas-metrics"), icon: Sparkles },
        { id: "ingesta-recuperacion", label: t("docs.nav.ingesta"), icon: Database },
        {
          id: "evaluacion-continua",
          label: t("docs.nav.evaluacion-continua"),
          icon: TrendingUp,
          subItems: [
            { id: "evaluacion-senales", label: t("docs.nav.evaluacion-senales"), icon: ShieldCheck },
            { id: "evaluacion-ledger-podas", label: t("docs.nav.evaluacion-ledger-podas"), icon: Layers },
            { id: "evaluacion-captura-pendientes", label: t("docs.nav.evaluacion-captura-pendientes"), icon: Sparkles },
            { id: "evaluacion-api-config", label: t("docs.nav.evaluacion-api-config"), icon: Sliders },
          ],
        },
        { id: "futuras-actualizaciones", label: t("docs.nav.futuras-actualizaciones"), icon: Zap },
      ],
    },
    {
      id: "vision-proyecto",
      category: t("docs.cat.visionProyecto"),
      items: [
        { id: "vision-comunidad", label: t("docs.nav.vision-comunidad"), icon: Users },
        { id: "vision-precios", label: t("docs.nav.vision-precios"), icon: Coins },
        { id: "vision-estrategia", label: t("docs.nav.vision-estrategia"), icon: Target },
      ],
    },
  ];

  if (!mounted) {
    return (
      <div className="min-h-screen bg-[#050506] text-[#e0e0e0]" />
    );
  }

  return (
    <div
      className="min-h-screen bg-[#050506] text-[#e0e0e0]"
      data-clarity-unmask="true"
    >
      {/* Telemetría y seguimiento de Microsoft Clarity habilitado en documentación */}
      <ClarityTracker />

      {/* HEADER DE LA DOCUMENTACIÓN */}
      <header className="sticky top-0 z-50 border-b border-white/10 bg-[#070709]/90 backdrop-blur-md px-2.5 sm:px-8 py-3">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between">
          <div className="flex items-center gap-2 sm:gap-4">
            <Link
              href="/"
              data-clarity-label="btn-docs-volver-inicio"
              className="inline-flex items-center gap-1.5 sm:gap-2 mono text-xs font-bold uppercase tracking-wider sm:tracking-widest text-[#00f2ff] hover:text-white transition-colors shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden xs:inline sm:inline">{t("docs.backToStart")}</span>
              <span className="xs:hidden sm:hidden">INICIO</span>
            </Link>

            <span className="hidden sm:inline text-white/20">|</span>

            <div className="flex items-center gap-2 shrink-0">
              <BookOpen className="h-5 w-5 text-[#00f2ff]" />
              <span className="title-friendly text-sm sm:text-base font-bold text-white">
                Solertis <span className="text-[#00f2ff]">Docs</span>
              </span>
              <span className="hidden sm:inline-block mono text-[10px] font-extrabold text-[#00ff9d] bg-[#00ff9d]/10 px-2 py-0.5 rounded border border-[#00ff9d]/30 ml-2">
                v1.0.4-BETA
              </span>
            </div>
          </div>

          {/* BUSCADOR DE DOCUMENTACIÓN */}
          <div className="flex items-center gap-3">
            <div className="relative max-w-xs w-full hidden md:block">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40" />
              <input
                id="docs-search"
                name="docsSearch"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("docs.search")}
                aria-label={t("docs.search")}
                data-clarity-label="input-docs-search"
                className="mono w-full rounded-lg border border-white/10 bg-black/50 py-1.5 pl-9 pr-4 text-xs text-white outline-none placeholder:text-white/30 focus:border-[#00f2ff]"
              />
            </div>
            <LanguageToggle />
          </div>
        </div>
      </header>

      {/* CONTENIDO PRINCIPAL: SIDEBAR + ARTÍCULO */}
      <div className="mx-auto max-w-[1440px] px-4 sm:px-6 md:px-8 lg:px-12 py-8">
        <div className="flex flex-col lg:flex-row gap-8">
          {/* SIDEBAR NAVEGACIÓN (CON TÍTULOS DESPLEGABLES / ACORDEÓN) */}
          <aside className="w-full lg:w-80 lg:shrink-0 border-r border-white/5 pr-0 lg:pr-6">
            <div className="sticky top-20 space-y-4">
              {docNavItems.map((group) => {
                const isOpen = openCategories[group.id] ?? true;
                return (
                  <div key={group.id} className="border-b border-white/5 pb-3">
                    {/* BOTÓN DESPLEGABLE DE TÍTULO DE CATEGORÍA */}
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggleCategory(group.id)}
                      data-clarity-label={`docs-toggle-cat-${group.id}`}
                      className="flex w-full items-center justify-between py-2 px-2.5 rounded-lg hover:bg-white/5 transition-all text-left group"
                    >
                      <span className="mono text-[11px] font-extrabold uppercase tracking-widest text-[#00f2ff] group-hover:text-white transition-colors">
                        {group.category}
                      </span>
                      {isOpen ? (
                        <ChevronDown className="h-4 w-4 text-[#00f2ff] transition-transform" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-white/40 group-hover:text-white transition-transform" />
                      )}
                    </button>

                    {/* LISTADO DE ARTÍCULOS DESPLEGABLES */}
                    {isOpen && (
                      <ul className="mt-1 space-y-1 pl-1">
                        {group.items.map((item) => {
                          const Icon = item.icon;
                          const subItems = "subItems" in item ? item.subItems : undefined;
                          const isSubActive = Boolean(subItems?.some((s) => s.id === activeSection));
                          const isActive = activeSection === item.id;
                          return (
                            <li key={item.id}>
                              <button
                                onClick={() => setActiveSection(item.id)}
                                data-clarity-label={`docs-nav-${item.id}`}
                                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs transition-all ${
                                  isActive
                                    ? "bg-[#00f2ff]/10 font-bold text-[#00f2ff] border border-[#00f2ff]/30 shadow-[0_0_15px_rgba(0,242,255,0.1)]"
                                    : isSubActive
                                    ? "bg-white/5 font-semibold text-white border border-white/10"
                                    : "text-white/60 hover:bg-white/5 hover:text-white"
                                }`}
                              >
                                <Icon className="h-4 w-4 flex-shrink-0" />
                                <span className="truncate">{item.label}</span>
                              </button>

                              {subItems && (
                                <ul className="mt-1 ml-4 space-y-1 border-l border-white/10 pl-2">
                                  {subItems.map((sub) => {
                                    const SubIcon = sub.icon;
                                    const isCurrentSub = activeSection === sub.id;
                                    return (
                                      <li key={sub.id}>
                                        <button
                                          onClick={() => setActiveSection(sub.id)}
                                          data-clarity-label={`docs-nav-${sub.id}`}
                                          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[11px] transition-all text-left ${
                                            isCurrentSub
                                              ? "bg-[#ffb800]/15 font-bold text-[#ffb800] border border-[#ffb800]/30"
                                              : "text-white/55 hover:bg-white/5 hover:text-white"
                                          }`}
                                        >
                                          <SubIcon className="h-3.5 w-3.5 flex-shrink-0" />
                                          <span className="truncate">{sub.label}</span>
                                        </button>
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>

          {/* ÁREA DE CONTENIDO */}
          <main className="flex-1 min-w-0 space-y-8">
            {/* BREADCRUMB */}
            <div className="flex items-center gap-2 mono text-xs text-white/40">
              <Link href="/" className="hover:text-white">Solertis</Link>
              <ChevronRight className="h-3 w-3" />
              <span>{t("docs.breadcrumb")}</span>
              <ChevronRight className="h-3 w-3" />
              <span className="text-[#00f2ff] capitalize">{activeSection.replace("-", " ")}</span>
            </div>

            {/* ARTÍCULO DE DOCUMENTACIÓN PRINCIPAL */}
            <div className="rounded-2xl border border-white/10 bg-[#0a0a0e] p-6 sm:p-10 shadow-2xl space-y-6">
              {/* ALERTA DE ESTADO BETA */}
              <div className="rounded-xl border border-[#ffb800]/40 bg-[#ffb800]/[0.05] p-4 flex items-start gap-3">
                <Sparkles className="h-5 w-5 text-[#ffb800] flex-shrink-0 mt-0.5" />
                <div className="mono text-xs text-white/80 leading-relaxed">
                  <strong className="text-[#ffb800]">{t("docs.beta.title")}</strong> {t("docs.beta.desc")}
                </div>
              </div>

              {/* SECCIÓN 1: INTRODUCCIÓN A SOLERTIS */}
              {activeSection === "introduccion" && (
                <div className="space-y-6">
                  <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                    {t("docs.intro.title")}
                  </h1>
                  <p className="mono text-sm leading-relaxed text-white/80">
                    {t("docs.intro.desc")}
                  </p>

                  <h3 className="title-friendly text-xl font-bold text-[#00f2ff] pt-4">
                    {t("docs.intro.principles")}
                  </h3>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-5 rounded-xl hover:border-[#00f2ff]/60 transition-all">
                      <Sparkles className="h-6 w-6 text-[#00f2ff] mb-3" />
                      <h4 className="title-friendly text-base font-bold text-white mb-2">
                        {t("docs.intro.p1.title")}
                      </h4>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.intro.p1.desc")}
                      </p>
                    </div>

                    <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-5 rounded-xl hover:border-[#00ff9d]/60 transition-all">
                      <Users className="h-6 w-6 text-[#00ff9d] mb-3" />
                      <h4 className="title-friendly text-base font-bold text-white mb-2">
                        {t("docs.intro.p2.title")}
                      </h4>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.intro.p2.desc")}
                      </p>
                    </div>

                    <div className="border border-[#ffb800]/30 bg-[#0f0f14] p-5 rounded-xl hover:border-[#ffb800]/60 transition-all">
                      <Target className="h-6 w-6 text-[#ffb800] mb-3" />
                      <h4 className="title-friendly text-base font-bold text-white mb-2">
                        {t("docs.intro.p3.title")}
                      </h4>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.intro.p3.desc")}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN 2: MANUAL DEL USUARIO FINAL (CON TARJETAS CLIKEABLES A LAS VISTAS) */}
              {activeSection === "manual-usuario" && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between border-b border-white/10 pb-4">
                    <div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.manual.title")}
                      </h1>
                      <p className="mono mt-1 text-xs text-[#00f2ff]">
                        {t("docs.manual.subtitle")}
                      </p>
                    </div>
                  </div>

                  <p className="mono text-sm leading-relaxed text-white/80">
                    {t("docs.manual.desc")}
                  </p>

                  <h3 className="title-friendly text-xl font-bold text-white pt-2">
                    {t("docs.manual.vistas")}
                  </h3>

                  <div className="grid gap-6 sm:grid-cols-1 md:grid-cols-3 pt-2">
                    <button
                      onClick={() => setActiveSection("vista-tecnica")}
                      data-clarity-label="btn-goto-vista-tecnica"
                      className="border border-[#00f2ff]/40 bg-[#0f0f14] p-6 rounded-xl space-y-3 text-left hover:border-[#00f2ff] hover:bg-[#00f2ff]/[0.05] transition-all group shadow-lg cursor-pointer"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#00f2ff]/10 text-[#00f2ff] border border-[#00f2ff]/30">
                            <Terminal className="h-5 w-5" />
                          </div>
                          <h3 className="title-friendly text-lg font-bold text-white group-hover:text-[#00f2ff] transition-colors">
                            {t("docs.manual.vista1.title")}
                          </h3>
                        </div>
                        <ChevronRight className="h-5 w-5 text-[#00f2ff] group-hover:translate-x-1 transition-transform" />
                      </div>
                      <p className="mono text-xs leading-relaxed text-white/70">
                        {t("docs.manual.vista1.desc")}
                      </p>
                    </button>

                    <button
                      onClick={() => setActiveSection("vista-contribuidor")}
                      data-clarity-label="btn-goto-vista-contribuidor"
                      className="border border-[#8b5cf6]/40 bg-[#0f0f14] p-6 rounded-xl space-y-3 text-left hover:border-[#8b5cf6] hover:bg-[#8b5cf6]/[0.05] transition-all group shadow-lg cursor-pointer"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#8b5cf6]/10 text-[#8b5cf6] border border-[#8b5cf6]/30">
                            <Users className="h-5 w-5" />
                          </div>
                          <h3 className="title-friendly text-lg font-bold text-white group-hover:text-[#8b5cf6] transition-colors">
                            {t("docs.manual.vista2.title")}
                          </h3>
                        </div>
                        <ChevronRight className="h-5 w-5 text-[#8b5cf6] group-hover:translate-x-1 transition-transform" />
                      </div>
                      <p className="mono text-xs leading-relaxed text-white/70">
                        {t("docs.manual.vista2.desc")}
                      </p>
                    </button>

                    <button
                      onClick={() => setActiveSection("vista-consumidor")}
                      data-clarity-label="btn-goto-vista-consumidor"
                      className="border border-[#00ff9d]/40 bg-[#0f0f14] p-6 rounded-xl space-y-3 text-left hover:border-[#00ff9d] hover:bg-[#00ff9d]/[0.05] transition-all group shadow-lg cursor-pointer"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#00ff9d]/10 text-[#00ff9d] border border-[#00ff9d]/30">
                            <Globe className="h-5 w-5" />
                          </div>
                          <h3 className="title-friendly text-lg font-bold text-white group-hover:text-[#00ff9d] transition-colors">
                            {t("docs.manual.vista3.title")}
                          </h3>
                        </div>
                        <ChevronRight className="h-5 w-5 text-[#00ff9d] group-hover:translate-x-1 transition-transform" />
                      </div>
                      <p className="mono text-xs leading-relaxed text-white/70">
                        {t("docs.manual.vista3.desc")}
                      </p>
                    </button>
                  </div>
                </div>
              )}

              {/* SECCIÓN 3: VISTA TÉCNICA (NUEVA VISTA DETALLADA) */}
              {activeSection === "vista-tecnica" && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between border-b border-white/10 pb-4">
                    <div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.tech.title")}
                      </h1>
                      <p className="mono mt-1 text-xs text-[#00f2ff]">
                        {t("docs.tech.subtitle")} <code className="text-[#00f2ff]">rag_node</code>.
                      </p>
                    </div>
                  </div>

                  <p className="mono text-sm leading-relaxed text-white/80">
                    {t("docs.tech.desc")}
                  </p>

                  <div className="space-y-4 pt-2">
                    {/* SECCIÓN 1: DATA CARD */}
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                      <div className="flex items-center gap-2 text-[#00f2ff]">
                        <FileText className="h-5 w-5" />
                        <h3 className="title-friendly text-lg font-bold text-white">{t("docs.tech.tab1.title")}</h3>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.tech.tab1.desc")}
                      </p>
                    </div>

                    {/* SECCIÓN 2: DISCUSIÓN */}
                    <div className="border border-[#8b5cf6]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                      <div className="flex items-center gap-2 text-[#8b5cf6]">
                        <MessageSquare className="h-5 w-5" />
                        <h3 className="title-friendly text-lg font-bold text-white">{t("docs.tech.tab2.title")}</h3>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.tech.tab2.desc")}
                      </p>
                    </div>

                    {/* SECCIÓN 3: CODE */}
                    <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                      <div className="flex items-center gap-2 text-[#00ff9d]">
                        <FileCode className="h-5 w-5" />
                        <h3 className="title-friendly text-lg font-bold text-white">{t("docs.tech.tab3.title")}</h3>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.tech.tab3.desc")}
                      </p>
                    </div>

                    {/* SECCIÓN 4: CONTRIBUTION */}
                    <div className="border border-[#ffb800]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                      <div className="flex items-center gap-2 text-[#ffb800]">
                        <Share2 className="h-5 w-5" />
                        <h3 className="title-friendly text-lg font-bold text-white">{t("docs.tech.tab4.title")}</h3>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.tech.tab4.desc")}
                      </p>
                    </div>

                    {/* SECCIÓN 5: FORK'S */}
                    <div className="border border-[#ff2a6d]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                      <div className="flex items-center gap-2 text-[#ff2a6d]">
                        <GitFork className="h-5 w-5" />
                        <h3 className="title-friendly text-lg font-bold text-white">{t("docs.tech.tab5.title")}</h3>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.tech.tab5.desc")}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN 4: VISTA DE CONTRIBUIDOR (NUEVA VISTA DETALLADA) */}
              {activeSection === "vista-contribuidor" && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between border-b border-white/10 pb-4">
                    <div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.contrib.title")}
                      </h1>
                      <p className="mono mt-1 text-xs text-[#8b5cf6]">
                        {t("docs.contrib.subtitle")}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-6">
                    {/* PARTE 1: FUNCIONAMIENTO DE LAS PREGUNTAS Y APORTE LIBRE */}
                    <div className="border border-[#8b5cf6]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-xl font-bold text-white flex items-center gap-2">
                        <Users className="h-5 w-5 text-[#8b5cf6]" />
                        {t("docs.contrib.modes")}
                      </h3>

                      <p className="mono text-xs text-white/80 leading-relaxed">
                        {t("docs.contrib.modesDesc")}
                      </p>

                      <div className="space-y-2 pl-2">
                        <div className="border-l-2 border-[#8b5cf6] pl-3 py-1">
                          <strong className="text-[#8b5cf6] mono text-xs uppercase block">{t("docs.contrib.mode1.title")}</strong>
                          <span className="mono text-xs text-white/70">
                            {t("docs.contrib.mode1.desc")}
                          </span>
                        </div>

                        <div className="border-l-2 border-[#00ff9d] pl-3 py-1">
                          <strong className="text-[#00ff9d] mono text-xs uppercase block">{t("docs.contrib.mode2.title")}</strong>
                          <span className="mono text-xs text-white/70">
                            {t("docs.contrib.mode2.desc")}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* PARTE 2: BOTÓN ABOUT THIS NODE */}
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-xl font-bold text-white flex items-center gap-2">
                        <Info className="h-5 w-5 text-[#00f2ff]" />
                        {t("docs.contrib.aboutTitle")}
                      </h3>

                      <p className="mono text-xs text-white/80 leading-relaxed">
                        {t("docs.contrib.aboutDesc")}
                      </p>

                      <ul className="mono text-xs text-white/70 space-y-2 pl-4">
                        <li className="flex items-center gap-2">• {t("docs.contrib.about1")}</li>
                        <li className="flex items-center gap-2">• {t("docs.contrib.about2")}</li>
                        <li className="flex items-center gap-2">• {t("docs.contrib.about3")}</li>
                        <li className="flex items-center gap-2">• {t("docs.contrib.about4")}</li>
                        <li className="flex items-center gap-2">• {t("docs.contrib.about5")}</li>
                      </ul>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN 5: VISTA CONSUMIDOR (NUEVA VISTA DETALLADA) */}
              {activeSection === "vista-consumidor" && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between border-b border-white/10 pb-4">
                    <div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.consumer.title")}
                      </h1>
                      <p className="mono mt-1 text-xs text-[#00ff9d]">
                        {t("docs.consumer.subtitle")}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-6">
                    {/* PARTE 1: GENERACIÓN DE API-KEY PERSONAL */}
                    <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-xl font-bold text-white flex items-center gap-2">
                        <Key className="h-5 w-5 text-[#00ff9d]" />
                        {t("docs.consumer.apiKey")}
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.consumer.apiKeyDesc")}
                      </p>
                    </div>

                    {/* PARTE 2: INTERFAZ DE CHAT */}
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-xl font-bold text-white flex items-center gap-2">
                        <MessageSquare className="h-5 w-5 text-[#00f2ff]" />
                        {t("docs.consumer.chat")}
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.consumer.chatDesc")}
                      </p>
                    </div>

                    {/* PARTE 3: REDIRECCIÓN A MÉTRICAS RAGAS AUDITABLES */}
                    <div className="border border-[#ffb800]/40 bg-gradient-to-r from-[#ffb800]/[0.05] via-[#0f0f14] to-[#00f2ff]/[0.05] p-6 rounded-xl space-y-4 shadow-xl">
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
                        <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                          <Sparkles className="h-5 w-5 text-[#ffb800]" />
                          {t("docs.ragas.title")}
                        </h3>
                        <span className="mono text-[10px] font-extrabold uppercase px-2.5 py-0.5 rounded border border-[#ffb800]/40 bg-[#ffb800]/10 text-[#ffb800]">
                          Estándar de Evaluación
                        </span>
                      </div>

                      <p className="mono text-xs text-white/80 leading-relaxed">
                        {t("docs.ragas.whatIsDesc")}
                      </p>

                      <div className="pt-2 flex justify-end">
                        <button
                          onClick={() => setActiveSection("ragas-metrics")}
                          data-clarity-label="btn-goto-ragas-metrics"
                          className="mono text-xs font-extrabold px-4 py-2.5 rounded-xl border border-[#ffb800]/40 bg-[#ffb800]/10 text-[#ffb800] hover:bg-[#ffb800] hover:text-black transition-all flex items-center gap-2 cursor-pointer shadow-[0_0_15px_rgba(255,184,0,0.15)]"
                        >
                          <span>Explorar Especificación de Métricas RAGAS Auditables →</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN 6: CREACIÓN DE NODOS RAG (11 ETAPAS DESPLEGABLES) */}
              {activeSection === "crear-nodo" && (
                <div className="space-y-6">
                  <div>
                    <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                      {t("docs.createRag.title")}
                    </h1>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.createRag.subtitle")}
                    </p>
                  </div>

                  <div className="space-y-3 pt-2">
                    {/* ETAPA 1: DESCRIPCIÓN GENERAL */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step1")}
                        data-clarity-label="toggle-nodestep-1"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#00f2ff] bg-[#00f2ff]/10 px-2.5 py-1 rounded border border-[#00f2ff]/30">
                            {t("docs.createRag.step1")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step1Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step1 ? (
                          <ChevronDown className="h-4 w-4 text-[#00f2ff]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step1 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 space-y-3 leading-relaxed">
                          <p>
                            {t("docs.createRag.step1Desc")}
                          </p>
                          <ul className="space-y-1.5 pl-4 text-white/70">
                            <li className="flex items-center gap-2">• <strong className="text-white">{t("docs.createRag.step1Fields")}</strong></li>
                          </ul>
                        </div>
                      )}
                    </div>

                    {/* ETAPA 2: SERVIDORES MCP */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step2")}
                        data-clarity-label="toggle-nodestep-2"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#00ff9d] bg-[#00ff9d]/10 px-2.5 py-1 rounded border border-[#00ff9d]/30">
                            {t("docs.createRag.step2")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step2Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step2 ? (
                          <ChevronDown className="h-4 w-4 text-[#00ff9d]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step2 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 space-y-3 leading-relaxed">
                          <p>
                            {t("docs.createRag.step2Desc")}
                          </p>
                          <ul className="space-y-1.5 pl-4 text-white/70">
                            <li className="flex items-center gap-2">• <strong className="text-white">{t("docs.createRag.step2Fields")}</strong></li>
                          </ul>
                        </div>
                      )}
                    </div>

                    {/* ETAPA 3: HABILIDADES DEL AGENTE (SKILLS) */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step3")}
                        data-clarity-label="toggle-nodestep-3"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#8b5cf6] bg-[#8b5cf6]/10 px-2.5 py-1 rounded border border-[#8b5cf6]/30">
                            {t("docs.createRag.step3")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step3Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step3 ? (
                          <ChevronDown className="h-4 w-4 text-[#8b5cf6]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step3 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 leading-relaxed">
                          {t("docs.createRag.step3Desc")}
                        </div>
                      )}
                    </div>

                    {/* ETAPA 4: FUENTES DE DATOS */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step4")}
                        data-clarity-label="toggle-nodestep-4"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#ffb800] bg-[#ffb800]/10 px-2.5 py-1 rounded border border-[#ffb800]/30">
                            {t("docs.createRag.step4")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step4Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step4 ? (
                          <ChevronDown className="h-4 w-4 text-[#ffb800]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step4 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 leading-relaxed">
                          {t("docs.createRag.step4Desc")}
                        </div>
                      )}
                    </div>

                    {/* ETAPA 5: BENCHMARKS */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step5")}
                        data-clarity-label="toggle-nodestep-5"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#ff2a6d] bg-[#ff2a6d]/10 px-2.5 py-1 rounded border border-[#ff2a6d]/30">
                            {t("docs.createRag.step5")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step5Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step5 ? (
                          <ChevronDown className="h-4 w-4 text-[#ff2a6d]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step5 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 leading-relaxed space-y-2">
                          <p>
                            {t("docs.createRag.step5Desc")}
                          </p>
                          <p>
                            {t("docs.createRag.step5Extra")}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* ETAPA 6: EVALUACIÓN COLABORATIVA */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step6")}
                        data-clarity-label="toggle-nodestep-6"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#00f2ff] bg-[#00f2ff]/10 px-2.5 py-1 rounded border border-[#00f2ff]/30">
                            {t("docs.createRag.step6")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step6Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step6 ? (
                          <ChevronDown className="h-4 w-4 text-[#00f2ff]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step6 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 leading-relaxed">
                          {t("docs.createRag.step6Desc")}
                        </div>
                      )}
                    </div>

                    {/* ETAPA 7: ARQUITECTURA DE MODELOS */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step7")}
                        data-clarity-label="toggle-nodestep-7"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#00ff9d] bg-[#00ff9d]/10 px-2.5 py-1 rounded border border-[#00ff9d]/30">
                            {t("docs.createRag.step7")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step7Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step7 ? (
                          <ChevronDown className="h-4 w-4 text-[#00ff9d]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step7 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 space-y-3 leading-relaxed">
                          <p>• <strong>{t("docs.createRag.step7Inference")}</strong> {t("docs.createRag.step7InferenceDesc")}</p>
                          <p>• <strong>{t("docs.createRag.step7Embeddings")}</strong> {t("docs.createRag.step7EmbeddingsDesc")}</p>
                          <p>• <strong>{t("docs.createRag.step7Judge")}</strong> {t("docs.createRag.step7JudgeDesc")}</p>
                          <p>• <strong>{t("docs.createRag.step7Ingestion")}</strong> {t("docs.createRag.step7IngestionDesc")}</p>
                          <p>• <strong>{t("docs.createRag.step7Recovery")}</strong> {t("docs.createRag.step7RecoveryDesc")}</p>
                        </div>
                      )}
                    </div>

                    {/* ETAPA 8: PROGRAMA DE RECOMPENSAS (RAGAS) */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step8")}
                        data-clarity-label="toggle-nodestep-8"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#8b5cf6] bg-[#8b5cf6]/10 px-2.5 py-1 rounded border border-[#8b5cf6]/30">
                            {t("docs.createRag.step8")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step8Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step8 ? (
                          <ChevronDown className="h-4 w-4 text-[#8b5cf6]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step8 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 space-y-2 leading-relaxed">
                          <p className="font-bold text-white">{t("docs.createRag.step8Desc")}</p>
                          <p>• <strong>{t("docs.createRag.step8Reward")}</strong></p>
                          <p>• <strong>{t("docs.createRag.step8NoReward")}</strong></p>
                        </div>
                      )}
                    </div>

                    {/* ETAPA 9: BASE DE DATOS */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step9")}
                        data-clarity-label="toggle-nodestep-9"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#ffb800] bg-[#ffb800]/10 px-2.5 py-1 rounded border border-[#ffb800]/30">
                            {t("docs.createRag.step9")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step9Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step9 ? (
                          <ChevronDown className="h-4 w-4 text-[#ffb800]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step9 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 leading-relaxed">
                          {t("docs.createRag.step9Desc")}
                        </div>
                      )}
                    </div>

                    {/* ETAPA 10: MODELO DE MONETIZACIÓN */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step10")}
                        data-clarity-label="toggle-nodestep-10"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#ff2a6d] bg-[#ff2a6d]/10 px-2.5 py-1 rounded border border-[#ff2a6d]/30">
                            {t("docs.createRag.step10")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step10Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step10 ? (
                          <ChevronDown className="h-4 w-4 text-[#ff2a6d]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step10 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 leading-relaxed">
                          {t("docs.createRag.step10Desc")}
                        </div>
                      )}
                    </div>

                    {/* ETAPA 11: LICENCIA DEL NODO RAG */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleNodeStep("step11")}
                        data-clarity-label="toggle-nodestep-11"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#00f2ff] bg-[#00f2ff]/10 px-2.5 py-1 rounded border border-[#00f2ff]/30">
                            {t("docs.createRag.step11")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createRag.step11Title")}
                          </h3>
                        </div>
                        {openNodeSteps.step11 ? (
                          <ChevronDown className="h-4 w-4 text-[#00f2ff]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openNodeSteps.step11 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/80 leading-relaxed">
                          {t("docs.createRag.step11Desc")}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN 7: CREAR MCP */}
              {activeSection === "crear-mcp" && (
                <div className="space-y-6">
                  <div>
                    <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                      {t("docs.createMcp.title")}
                    </h1>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.createMcp.subtitle")}
                    </p>
                  </div>

                  <div className="space-y-3 pt-2">
                    {/* ETAPA MCP 1: DEFINICIÓN DE HERRAMIENTAS */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleMcpStep("mcpStep1")}
                        data-clarity-label="toggle-mcpstep-1"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#00f2ff] bg-[#00f2ff]/10 px-2.5 py-1 rounded border border-[#00f2ff]/30">
                            {t("docs.createMcp.step1")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createMcp.step1Title")}
                          </h3>
                        </div>
                        {openMcpSteps.mcpStep1 ? (
                          <ChevronDown className="h-4 w-4 text-[#00f2ff]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openMcpSteps.mcpStep1 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/70 space-y-2">
                          <p>• {t("docs.createMcp.step1Desc1")}</p>
                          <p>• {t("docs.createMcp.step1Desc2")}</p>
                        </div>
                      )}
                    </div>

                    {/* ETAPA MCP 2: ENDPOINT DE EJECUCIÓN */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <button
                        onClick={() => toggleMcpStep("mcpStep2")}
                        data-clarity-label="toggle-mcpstep-2"
                        className="flex w-full items-center justify-between p-4 text-left hover:bg-white/5 transition-all"
                      >
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#00ff9d] bg-[#00ff9d]/10 px-2.5 py-1 rounded border border-[#00ff9d]/30">
                            {t("docs.createMcp.step2")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createMcp.step2Title")}
                          </h3>
                        </div>
                        {openMcpSteps.mcpStep2 ? (
                          <ChevronDown className="h-4 w-4 text-[#00ff9d]" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-white/40" />
                        )}
                      </button>

                      {openMcpSteps.mcpStep2 && (
                        <div className="border-t border-white/10 p-5 bg-black/40 mono text-xs text-white/70 space-y-2">
                          <p>• {t("docs.createMcp.step2Desc1")}</p>
                          <p>• {t("docs.createMcp.step2Desc2")}</p>
                        </div>
                      )}
                    </div>

                    {/* ETAPA MCP 3: SELECCIÓN DE COSTO POR LLAMADA */}
                    <div className="border border-white/10 bg-[#0f0f14] rounded-xl overflow-hidden">
                      <div className="p-4">
                        <div className="flex items-center gap-3">
                          <span className="mono text-xs font-black text-[#ffb800] bg-[#ffb800]/10 px-2.5 py-1 rounded border border-[#ffb800]/30">
                            {t("docs.createMcp.step3")}
                          </span>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.createMcp.step3Title")}
                          </h3>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN 8: BENCHMARKS COMUNITARIOS */}
              {activeSection === "benchmarks-comunitarios" && (
                <div className="space-y-6">
                  <div className="flex items-center justify-between border-b border-white/10 pb-4">
                    <div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.benchmarks.title")}
                      </h1>
                      <p className="mono mt-1 text-xs text-[#00ff9d]">
                        {t("docs.benchmarks.subtitle")}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-6">
                    {/* CÓMO HACER UN BUEN BENCHMARK */}
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <Target className="h-5 w-5 text-[#00f2ff]" />
                        {t("docs.benchmarks.howTo")}
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.benchmarks.howToDesc")}
                      </p>
                    </div>

                    {/* LIMITACIONES */}
                    <div className="border border-[#ff2a6d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <AlertCircle className="h-5 w-5 text-[#ff2a6d]" />
                        {t("docs.benchmarks.limitations")}
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.benchmarks.limitationsDesc")}
                      </p>
                      <p className="mono text-xs text-white/80 leading-relaxed">
                        {t("docs.benchmarks.limitationsFix")}
                      </p>
                    </div>

                    {/* ALERTA DE PRIVACIDAD & OVERFITTING */}
                    <div className="border border-[#ffb800]/40 bg-[#ffb800]/[0.05] p-6 rounded-xl space-y-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#ffb800]/10 text-[#ffb800] border border-[#ffb800]/30">
                          <ShieldCheck className="h-5 w-5" />
                        </div>
                        <h3 className="title-friendly text-lg font-bold text-white">
                          {t("docs.benchmarks.privacy")}
                        </h3>
                      </div>
                      <p className="mono text-xs text-white/80 leading-relaxed">
                        {t("docs.benchmarks.privacyDesc")}
                      </p>
                    </div>

                    {/* REUTILIZACIÓN A CIEGAS */}
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#00f2ff]/10 text-[#00f2ff] border border-[#00f2ff]/30">
                          <Target className="h-5 w-5" />
                        </div>
                        <h3 className="title-friendly text-lg font-bold text-white">
                          {t("docs.benchmarks.blindEval")}
                        </h3>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.benchmarks.blindEvalDesc")}
                      </p>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.benchmarks.blindEvalDesc2")}
                      </p>
                    </div>

                    {/* OBJETIVO Y BENEFICIOS */}
                    <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#00ff9d]/10 text-[#00ff9d] border border-[#00ff9d]/30">
                          <CheckCircle2 className="h-5 w-5" />
                        </div>
                        <h3 className="title-friendly text-lg font-bold text-white">
                          {t("docs.benchmarks.objetive")}
                        </h3>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.benchmarks.objetiveDesc")}
                      </p>
                      <ul className="mono text-xs text-white/70 space-y-1.5 pl-4 pt-1">
                        <li className="flex items-center gap-2">• {t("docs.benchmarks.fairComparative")} {t("docs.benchmarks.fairComparativeDesc")}</li>
                        <li className="flex items-center gap-2">• {t("docs.benchmarks.transparency")} {t("docs.benchmarks.transparencyDesc")}</li>
                        <li className="flex items-center gap-2">• {t("docs.benchmarks.freeInnovation")} {t("docs.benchmarks.freeInnovationDesc")}</li>
                      </ul>
                    </div>

                    {/* REFERENCIA A MÉTRICAS RAGAS AUDITABLES */}
                    <div className="border border-[#ffb800]/35 bg-gradient-to-r from-[#ffb800]/[0.06] via-[#0f0f14] to-[#00f2ff]/[0.05] p-6 rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-2 text-[#ffb800]">
                          <Sparkles className="h-5 w-5" />
                          <h3 className="title-friendly text-base sm:text-lg font-bold text-white">
                            {t("docs.benchmarks.ragasRefTitle")}
                          </h3>
                        </div>
                        <p className="mono text-xs text-white/75 leading-relaxed">
                          {t("docs.benchmarks.ragasRefDesc")}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSection("ragas-metrics");
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }}
                        className="mono inline-flex items-center gap-2 self-start sm:self-auto shrink-0 rounded-lg border border-[#ffb800]/50 bg-[#ffb800]/15 px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-[#ffb800] transition-all hover:bg-[#ffb800] hover:text-black cursor-pointer"
                      >
                        <span>{t("docs.nav.ragas-metrics")}</span>
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN: MÉTRICAS RAGAS AUDITABLES */}
              {activeSection === "ragas-metrics" && (
                <div className="space-y-6">
                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#ffb800]/10 text-[#ffb800] border border-[#ffb800]/30">
                        <Sparkles className="h-5 w-5" />
                      </div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.ragas.title")}
                      </h1>
                    </div>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.ragas.subtitle")}
                    </p>
                  </div>

                  {/* VISIÓN GENERAL Y CONCEPTO DE RAGAS */}
                  <div className="border border-[#ffb800]/40 bg-gradient-to-r from-[#ffb800]/[0.05] via-[#0f0f14] to-[#00f2ff]/[0.05] p-6 rounded-xl space-y-3 shadow-xl">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <HelpCircle className="h-5 w-5 text-[#ffb800]" />
                      {t("docs.ragas.whatIs")}
                    </h3>
                    <p className="mono text-xs text-white/80 leading-relaxed">
                      {t("docs.ragas.whatIsDesc")}
                    </p>
                  </div>

                  {/* DESGLOSE EXHAUSTIVO DE LAS 4 MÉTRICAS CLAVE */}
                  <div className="space-y-6 pt-2">
                    <h3 className="title-friendly text-xl font-extrabold text-white flex items-center gap-2 border-b border-white/10 pb-3">
                      <CheckCircle2 className="h-5 w-5 text-[#00ff9d]" />
                      Las 4 Dimensiones del Estándar RAGAS
                    </h3>

                    <div className="grid gap-6 sm:grid-cols-1 md:grid-cols-2">
                      {/* MÉTRICA 1: FAITHFULNESS */}
                      <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3 hover:border-[#00ff9d]/60 transition-all flex flex-col justify-between">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="mono text-[10px] font-extrabold uppercase px-2 py-0.5 rounded border border-[#00ff9d]/40 bg-[#00ff9d]/10 text-[#00ff9d]">
                              Dimensión 1
                            </span>
                            <span className="mono text-xs text-white/40">Rango: 0.0 — 1.0</span>
                          </div>
                          <h4 className="title-friendly text-lg font-bold text-white">
                            {t("docs.ragas.m1Title")}
                          </h4>
                          <p className="mono text-xs text-[#00ff9d] font-semibold">
                            {t("docs.ragas.m1Subtitle")}
                          </p>
                          <p className="mono text-xs text-white/70 leading-relaxed">
                            {t("docs.ragas.m1Desc")}
                          </p>
                        </div>
                        <div className="mt-3 p-3 rounded-lg bg-black/60 border border-[#00ff9d]/20 mono text-[11px] text-[#00ff9d]">
                          <code>{t("docs.ragas.m1Formula")}</code>
                        </div>
                      </div>

                      {/* MÉTRICA 2: ANSWER RELEVANCE */}
                      <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3 hover:border-[#00f2ff]/60 transition-all flex flex-col justify-between">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="mono text-[10px] font-extrabold uppercase px-2 py-0.5 rounded border border-[#00f2ff]/40 bg-[#00f2ff]/10 text-[#00f2ff]">
                              Dimensión 2
                            </span>
                            <span className="mono text-xs text-white/40">Rango: 0.0 — 1.0</span>
                          </div>
                          <h4 className="title-friendly text-lg font-bold text-white">
                            {t("docs.ragas.m2Title")}
                          </h4>
                          <p className="mono text-xs text-[#00f2ff] font-semibold">
                            {t("docs.ragas.m2Subtitle")}
                          </p>
                          <p className="mono text-xs text-white/70 leading-relaxed">
                            {t("docs.ragas.m2Desc")}
                          </p>
                        </div>
                        <div className="mt-3 p-3 rounded-lg bg-black/60 border border-[#00f2ff]/20 mono text-[11px] text-[#00f2ff]">
                          <code>{t("docs.ragas.m2Formula")}</code>
                        </div>
                      </div>

                      {/* MÉTRICA 3: CONTEXT RELEVANCE */}
                      <div className="border border-[#ffb800]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3 hover:border-[#ffb800]/60 transition-all flex flex-col justify-between">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="mono text-[10px] font-extrabold uppercase px-2 py-0.5 rounded border border-[#ffb800]/40 bg-[#ffb800]/10 text-[#ffb800]">
                              Dimensión 3
                            </span>
                            <span className="mono text-xs text-white/40">Rango: 0.0 — 1.0</span>
                          </div>
                          <h4 className="title-friendly text-lg font-bold text-white">
                            {t("docs.ragas.m3Title")}
                          </h4>
                          <p className="mono text-xs text-[#ffb800] font-semibold">
                            {t("docs.ragas.m3Subtitle")}
                          </p>
                          <p className="mono text-xs text-white/70 leading-relaxed">
                            {t("docs.ragas.m3Desc")}
                          </p>
                        </div>
                        <div className="mt-3 p-3 rounded-lg bg-black/60 border border-[#ffb800]/20 mono text-[11px] text-[#ffb800]">
                          <code>{t("docs.ragas.m3Formula")}</code>
                        </div>
                      </div>

                      {/* MÉTRICA 4: CONTEXT RECALL */}
                      <div className="border border-[#ff2a6d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3 hover:border-[#ff2a6d]/60 transition-all flex flex-col justify-between">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="mono text-[10px] font-extrabold uppercase px-2 py-0.5 rounded border border-[#ff2a6d]/40 bg-[#ff2a6d]/10 text-[#ff2a6d]">
                              Dimensión 4
                            </span>
                            <span className="mono text-xs text-white/40">Rango: 0.0 — 1.0</span>
                          </div>
                          <h4 className="title-friendly text-lg font-bold text-white">
                            {t("docs.ragas.m4Title")}
                          </h4>
                          <p className="mono text-xs text-[#ff2a6d] font-semibold">
                            {t("docs.ragas.m4Subtitle")}
                          </p>
                          <p className="mono text-xs text-white/70 leading-relaxed">
                            {t("docs.ragas.m4Desc")}
                          </p>
                        </div>
                        <div className="mt-3 p-3 rounded-lg bg-black/60 border border-[#ff2a6d]/20 mono text-[11px] text-[#ff2a6d]">
                          <code>{t("docs.ragas.m4Formula")}</code>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* PIPELINE DE AUDITORÍA PASO A PASO */}
                  <div className="border border-white/10 bg-[#070d14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2 border-b border-white/10 pb-3">
                      <Terminal className="h-5 w-5 text-[#00f2ff]" />
                      {t("docs.ragas.processTitle")}
                    </h3>
                    <div className="grid gap-3 sm:grid-cols-1 md:grid-cols-2 mono text-xs text-white/80">
                      <div className="border border-white/10 bg-black/50 p-4 rounded-lg space-y-1">
                        <span className="text-[#00f2ff] font-bold block">{t("docs.ragas.step1")}</span>
                      </div>
                      <div className="border border-white/10 bg-black/50 p-4 rounded-lg space-y-1">
                        <span className="text-[#00ff9d] font-bold block">{t("docs.ragas.step2")}</span>
                      </div>
                      <div className="border border-white/10 bg-black/50 p-4 rounded-lg space-y-1">
                        <span className="text-[#ffb800] font-bold block">{t("docs.ragas.step3")}</span>
                      </div>
                      <div className="border border-white/10 bg-black/50 p-4 rounded-lg space-y-1">
                        <span className="text-[#ff2a6d] font-bold block">{t("docs.ragas.step4")}</span>
                      </div>
                    </div>
                  </div>

                  {/* PREGUNTAS FRECUENTES (FAQ) DE RAGAS */}
                  <div className="border border-white/10 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2 border-b border-white/10 pb-3">
                      <HelpCircle className="h-5 w-5 text-[#00ff9d]" />
                      {t("docs.ragas.faqTitle")}
                    </h3>
                    <div className="space-y-4 mono text-xs">
                      <div className="space-y-1">
                        <h4 className="text-white font-bold text-sm flex items-center gap-2">
                          <span className="text-[#00ff9d]">Q:</span> {t("docs.ragas.faq1Q")}
                        </h4>
                        <p className="text-white/70 pl-5 leading-relaxed">{t("docs.ragas.faq1A")}</p>
                      </div>
                      <div className="space-y-1">
                        <h4 className="text-white font-bold text-sm flex items-center gap-2">
                          <span className="text-[#00f2ff]">Q:</span> {t("docs.ragas.faq2Q")}
                        </h4>
                        <p className="text-white/70 pl-5 leading-relaxed">{t("docs.ragas.faq2A")}</p>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN: ECONOMÍA INTERNA DE LA APP */}
              {activeSection === "economia-interna" && (
                <div className="space-y-6">
                  <div>
                    <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                      {t("docs.economy.title")}
                    </h1>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.economy.subtitle")}
                    </p>
                  </div>

                  <div className="space-y-4">
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <Coins className="h-5 w-5 text-[#00f2ff]" />
                        {t("docs.economy.coins")}
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.economy.coinsDesc")}
                      </p>
                      <ul className="mono text-xs text-white/70 space-y-1.5 pl-4">
                        <li className="flex items-center gap-2">• {t("docs.economy.coin1")} {t("docs.economy.coin1Desc")}</li>
                        <li className="flex items-center gap-2">• {t("docs.economy.coin3")} {t("docs.economy.coin3Desc")}</li>
                      </ul>
                    </div>

                    {/* TARJETA DESTACADA DE CAMPAÑAS DE EXPERTO CON LINK REDIRECCIONABLE */}
                    <div className="border border-[#00f2ff]/40 bg-gradient-to-r from-[#00f2ff]/[0.05] via-[#0f0f14] to-[#00ff9d]/[0.05] p-6 rounded-xl space-y-4 shadow-xl">
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
                        <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                          <Award className="h-5 w-5 text-[#00f2ff]" />
                          {t("docs.economy.expertCampaignsTitle")}
                        </h3>
                        <span className="mono text-[10px] font-extrabold uppercase px-2.5 py-0.5 rounded border border-[#00ff9d]/40 bg-[#00ff9d]/10 text-[#00ff9d]">
                          Destacado
                        </span>
                      </div>

                      <p className="mono text-xs text-white/80 leading-relaxed italic border-l-2 border-[#00f2ff] pl-3 py-1">
                        "{t("docs.economy.expertCampaignsDesc")}"
                      </p>

                      <div className="pt-2 flex justify-end">
                        <button
                          onClick={() => setActiveSection("campanas-experto")}
                          data-clarity-label="btn-goto-campanas-experto"
                          className="mono text-xs font-extrabold px-4 py-2.5 rounded-xl border border-[#00f2ff]/40 bg-[#00f2ff]/10 text-[#00f2ff] hover:bg-[#00f2ff] hover:text-black transition-all flex items-center gap-2 cursor-pointer shadow-[0_0_15px_rgba(0,242,255,0.15)]"
                        >
                          <span>{t("docs.economy.expertCampaignsBtn")}</span>
                        </button>
                      </div>
                    </div>

                    <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <Award className="h-5 w-5 text-[#00ff9d]" />
                        {t("docs.economy.badges")}
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.economy.badgesDesc")}
                      </p>
                    </div>

                    <div className="border border-[#ff2a6d]/40 bg-[#ff2a6d]/[0.05] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <AlertCircle className="h-5 w-5 text-[#ff2a6d]" />
                        {t("docs.economy.convertibility")}
                      </h3>
                      <p className="mono text-xs text-white/80 leading-relaxed">
                        {t("docs.economy.convertibilityDesc")}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN: CAMPAÑAS DE RECOMPENSAS DE EXPERTO */}
              {activeSection === "campanas-experto" && (
                <div className="space-y-6">
                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#00f2ff]/10 text-[#00f2ff] border border-[#00f2ff]/30">
                        <Award className="h-5 w-5" />
                      </div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.expert.title")}
                      </h1>
                    </div>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.expert.subtitle")}
                    </p>
                  </div>

                  {/* CITA PRINCIPAL / REGLA DE RECOMPENSAS DE EXPERTO */}
                  <div className="rounded-xl border border-[#00f2ff]/40 bg-[#00f2ff]/[0.05] p-6 space-y-3 shadow-xl">
                    <div className="flex items-center gap-2 text-[#00f2ff] mono text-xs font-bold uppercase tracking-wider">
                      <Sparkles className="h-4 w-4" />
                      <span>Regla Principal de Recompensas</span>
                    </div>
                    <p className="mono text-sm leading-relaxed text-white font-medium italic border-l-4 border-[#00f2ff] pl-4 py-1">
                      "{t("docs.expert.quote")}"
                    </p>
                  </div>

                  {/* TARJETAS DE INFORMACIÓN COMPLEMENTARIA DE RECOMPENSAS */}
                  <div className="grid gap-6 sm:grid-cols-1 md:grid-cols-3 pt-2">
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2 hover:border-[#00f2ff]/60 transition-all">
                      <div className="flex items-center gap-2 text-[#00f2ff]">
                        <ShieldCheck className="h-5 w-5" />
                        <h4 className="title-friendly text-base font-bold text-white">
                          {t("docs.expert.escrowTitle")}
                        </h4>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.expert.escrowDesc")}
                      </p>
                    </div>

                    <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2 hover:border-[#00ff9d]/60 transition-all">
                      <div className="flex items-center gap-2 text-[#00ff9d]">
                        <Sparkles className="h-5 w-5" />
                        <h4 className="title-friendly text-base font-bold text-white">
                          {t("docs.expert.ragasTitle")}
                        </h4>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.expert.ragasDesc")}
                      </p>
                    </div>

                    <div className="border border-[#ffb800]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2 hover:border-[#ffb800]/60 transition-all">
                      <div className="flex items-center gap-2 text-[#ffb800]">
                        <Coins className="h-5 w-5" />
                        <h4 className="title-friendly text-base font-bold text-white">
                          {t("docs.expert.splitTitle")}
                        </h4>
                      </div>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.expert.splitDesc")}
                      </p>
                    </div>
                  </div>

                  {/* GUÍA DE ACCESO DESDE LA VENTANA COMPETICIÓN */}
                  <div className="border border-white/10 bg-[#070d14] p-6 rounded-xl space-y-3">
                    <h3 className="title-friendly text-base font-bold text-white flex items-center gap-2">
                      <Terminal className="h-5 w-5 text-[#00f2ff]" />
                      {t("docs.expert.accessTitle")}
                    </h3>
                    <p className="mono text-xs text-white/80 leading-relaxed">
                      {t("docs.expert.accessDesc")}
                    </p>
                  </div>
                </div>
              )}

              {/* SECCIÓN: ¿QUÉ ES UN RAG NODE? */}
              {activeSection === "que-es-rag-node" && (
                <div className="space-y-6">
                  <div>
                    <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                      {t("docs.ragNode.title")}
                    </h1>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.ragNode.subtitle")}
                    </p>
                  </div>

                  <div className="space-y-4">
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <p className="mono text-xs text-white/80 leading-relaxed">
                        {t("docs.ragNode.desc")}
                      </p>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                        <h3 className="title-friendly text-base font-bold text-[#00f2ff] flex items-center gap-2">
                          <Settings className="h-5 w-5" />
                          {t("docs.ragNode.skills")}
                        </h3>
                        <p className="mono text-xs text-white/70 leading-relaxed">
                          {t("docs.ragNode.skillsDesc")}
                        </p>
                      </div>

                      <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                        <h3 className="title-friendly text-base font-bold text-[#00ff9d] flex items-center gap-2">
                          <Network className="h-5 w-5" />
                          {t("docs.ragNode.mcp")}
                        </h3>
                        <p className="mono text-xs text-white/70 leading-relaxed">
                          {t("docs.ragNode.mcpDesc")}
                        </p>
                      </div>

                      <div className="border border-[#8b5cf6]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                        <h3 className="title-friendly text-base font-bold text-[#8b5cf6] flex items-center gap-2">
                          <Database className="h-5 w-5" />
                          {t("docs.ragNode.ragOrGraph")}
                        </h3>
                        <p className="mono text-xs text-white/70 leading-relaxed">
                          {t("docs.ragNode.ragOrGraphDesc")}
                        </p>
                      </div>

                      <div className="border border-[#ffb800]/30 bg-[#0f0f14] p-5 rounded-xl space-y-2">
                        <h3 className="title-friendly text-base font-bold text-[#ffb800] flex items-center gap-2">
                          <Target className="h-5 w-5" />
                          {t("docs.ragNode.evaluation")}
                        </h3>
                        <p className="mono text-xs text-white/70 leading-relaxed">
                          {t("docs.ragNode.evaluationDesc")}
                        </p>
                      </div>
                    </div>

                    <div className="border border-[#ff2a6d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <MessageSquare className="h-5 w-5 text-[#ff2a6d]" />
                        {t("docs.ragNode.prompts")}
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.ragNode.promptsDesc")}
                      </p>
                    </div>

                    <div className="border border-white/10 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <p className="mono text-xs text-white/80 leading-relaxed">
                        {t("docs.ragNode.summary")}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN: INGESTA Y RECUPERACIÓN DE INFORMACIÓN */}
              {activeSection === "ingesta-recuperacion" && (
                <div className="space-y-6">
                  <div>
                    <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                      {t("docs.ingesta.title")}
                    </h1>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.ingesta.subtitle")}
                    </p>
                  </div>

                  <div className="space-y-6">
                    {/* PINECONE */}
                    <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <Database className="h-5 w-5 text-[#00f2ff]" />
                        Pinecone
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.ingesta.vectorDesc")}
                      </p>
                    </div>

                    {/* NEO4J */}
                    <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <Network className="h-5 w-5 text-[#00ff9d]" />
                        Neo4j
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.ingesta.graphDesc")}
                      </p>
                    </div>

                    {/* MÉTODO PROPIO */}
                    <div className="border border-[#8b5cf6]/30 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <Settings className="h-5 w-5 text-[#8b5cf6]" />
                        {t("docs.ingesta.customTitle")}
                      </h3>
                      <p className="mono text-xs text-white/70 leading-relaxed">
                        {t("docs.ingesta.customDesc")}
                      </p>

                      <div className="space-y-3 pl-2">
                        <div className="border-l-2 border-[#00f2ff] pl-3 py-1">
                          <strong className="text-[#00f2ff] mono text-xs uppercase block mb-1">{t("docs.ingesta.vectorPure")}</strong>
                          <span className="mono text-xs text-white/70">
                            {t("docs.ingesta.vectorPureDesc")}
                          </span>
                        </div>

                        <div className="border-l-2 border-[#00ff9d] pl-3 py-1">
                          <strong className="text-[#00ff9d] mono text-xs uppercase block mb-1">{t("docs.ingesta.graphLabel")}</strong>
                          <span className="mono text-xs text-white/70">
                            {t("docs.ingesta.graphLabelDesc")}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* SECCIÓN: EVALUACIÓN CONTINUA Y CONSOLIDACIÓN */}
              {activeSection === "evaluacion-continua" && (
                <div className="space-y-6">
                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#ffb800]/10 text-[#ffb800] border border-[#ffb800]/30">
                        <TrendingUp className="h-5 w-5" />
                      </div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.conteval.title")}
                      </h1>
                    </div>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.conteval.subtitle")}
                    </p>
                  </div>

                  {/* ¿QUÉ ES? */}
                  <div className="border border-[#ffb800]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <Sparkles className="h-5 w-5 text-[#ffb800]" />
                      {t("docs.conteval.whatIsTitle")}
                    </h3>
                    <p className="mono text-xs text-white/80 leading-relaxed">
                      {t("docs.conteval.whatIsDesc")}
                    </p>
                  </div>

                  {/* ¿CÓMO FUNCIONA? */}
                  <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <Cpu className="h-5 w-5 text-[#00f2ff]" />
                      {t("docs.conteval.howWorksTitle")}
                    </h3>

                    <div className="space-y-3 pl-2">
                      <div className="border-l-2 border-[#00f2ff] pl-3 py-1">
                        <strong className="text-[#00f2ff] mono text-xs block mb-1">{t("docs.conteval.howWorksStep1Title")}</strong>
                        <span className="mono text-xs text-white/70 leading-relaxed">
                          {t("docs.conteval.howWorksStep1Desc")}
                        </span>
                      </div>

                      <div className="border-l-2 border-[#8b5cf6] pl-3 py-1">
                        <strong className="text-[#8b5cf6] mono text-xs block mb-1">{t("docs.conteval.howWorksStep2Title")}</strong>
                        <span className="mono text-xs text-white/70 leading-relaxed">
                          {t("docs.conteval.howWorksStep2Desc")}
                        </span>
                      </div>

                      <div className="border-l-2 border-[#00ff9d] pl-3 py-1">
                        <strong className="text-[#00ff9d] mono text-xs block mb-1">{t("docs.conteval.howWorksStep3Title")}</strong>
                        <span className="mono text-xs text-white/70 leading-relaxed">
                          {t("docs.conteval.howWorksStep3Desc")}
                        </span>
                      </div>

                      <div className="border-l-2 border-[#ffb800] pl-3 py-1">
                        <strong className="text-[#ffb800] mono text-xs block mb-1">{t("docs.conteval.howWorksStep4Title")}</strong>
                        <span className="mono text-xs text-white/70 leading-relaxed">
                          {t("docs.conteval.howWorksStep4Desc")}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* ¿CÓMO USARLA CON UN RAG_NODE? */}
                  <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-5">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <Terminal className="h-5 w-5 text-[#00ff9d]" />
                      {t("docs.conteval.howToUseTitle")}
                    </h3>

                    <div className="space-y-2.5">
                      <h4 className="mono text-xs font-bold uppercase tracking-wider text-[#00ff9d]">
                        {t("docs.conteval.howToUseUiTitle")}
                      </h4>
                      <ul className="space-y-2 mono text-xs text-white/80 leading-relaxed">
                        <li>{t("docs.conteval.howToUseUiStep1")}</li>
                        <li>{t("docs.conteval.howToUseUiStep2")}</li>
                        <li>{t("docs.conteval.howToUseUiStep3")}</li>
                        <li>{t("docs.conteval.howToUseUiStep4")}</li>
                      </ul>
                    </div>

                    <div className="space-y-2.5 border-t border-white/10 pt-4">
                      <h4 className="mono text-xs font-bold uppercase tracking-wider text-[#00f2ff]">
                        {t("docs.conteval.howToUseApiTitle")}
                      </h4>
                      <div className="rounded-lg border border-white/10 bg-black/70 p-4 space-y-2 mono text-xs text-white/80 leading-relaxed">
                        <p>{t("docs.conteval.howToUseApiConfig")}</p>
                        <p>{t("docs.conteval.howToUseApiLedger")}</p>
                        <p>{t("docs.conteval.howToUseApiActions")}</p>
                        <p>{t("docs.conteval.howToUseApiFeedback")}</p>
                      </div>
                    </div>
                  </div>

                  {/* SUBSECCIONES PARA PROFUNDIZAR */}
                  <div className="border border-white/15 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <div>
                      <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                        <Layers className="h-5 w-5 text-[#ffb800]" />
                        {t("docs.conteval.subNavTitle")}
                      </h3>
                      <p className="mono mt-1 text-xs text-white/70 leading-relaxed">
                        {t("docs.conteval.subNavSubtitle")}
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {[
                        {
                          id: "evaluacion-senales",
                          title: t("docs.conteval.card1Title"),
                          desc: t("docs.conteval.card1Desc"),
                          accent: "border-[#00f2ff]/35 hover:border-[#00f2ff]",
                          color: "text-[#00f2ff]",
                          icon: ShieldCheck,
                        },
                        {
                          id: "evaluacion-ledger-podas",
                          title: t("docs.conteval.card2Title"),
                          desc: t("docs.conteval.card2Desc"),
                          accent: "border-[#8b5cf6]/35 hover:border-[#8b5cf6]",
                          color: "text-[#8b5cf6]",
                          icon: Layers,
                        },
                        {
                          id: "evaluacion-captura-pendientes",
                          title: t("docs.conteval.card3Title"),
                          desc: t("docs.conteval.card3Desc"),
                          accent: "border-[#00ff9d]/35 hover:border-[#00ff9d]",
                          color: "text-[#00ff9d]",
                          icon: Sparkles,
                        },
                        {
                          id: "evaluacion-api-config",
                          title: t("docs.conteval.card4Title"),
                          desc: t("docs.conteval.card4Desc"),
                          accent: "border-[#ffb800]/35 hover:border-[#ffb800]",
                          color: "text-[#ffb800]",
                          icon: Sliders,
                        },
                      ].map((card) => {
                        const CardIcon = card.icon;
                        return (
                          <button
                            key={card.id}
                            onClick={() => setActiveSection(card.id)}
                            className={`text-left rounded-xl border bg-black/50 p-4 transition-all space-y-2 group ${card.accent}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className={`mono text-xs font-bold flex items-center gap-2 ${card.color}`}>
                                <CardIcon className="h-4 w-4" />
                                {card.title}
                              </span>
                              <ChevronRight className="h-4 w-4 text-white/40 group-hover:text-white group-hover:translate-x-0.5 transition-all" />
                            </div>
                            <p className="mono text-xs text-white/70 leading-relaxed">
                              {card.desc}
                            </p>
                            <span className={`inline-block mono text-[11px] font-semibold ${card.color}`}>
                              {t("docs.conteval.openSubsection")} →
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* SUBSECCIÓN 1: SEÑALES, PRIVACIDAD Y FEEDBACK */}
              {activeSection === "evaluacion-senales" && (
                <div className="space-y-6">
                  <button
                    onClick={() => setActiveSection("evaluacion-continua")}
                    className="inline-flex items-center gap-1.5 mono text-xs text-[#00f2ff] hover:text-white transition-colors"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t("docs.conteval.backToOverview")}
                  </button>

                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#00f2ff]/10 text-[#00f2ff] border border-[#00f2ff]/30">
                        <ShieldCheck className="h-5 w-5" />
                      </div>
                      <h1 className="title-friendly text-2xl sm:text-3xl font-extrabold text-white">
                        {t("docs.conteval.s1.title")}
                      </h1>
                    </div>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.conteval.s1.subtitle")}
                    </p>
                  </div>

                  <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <Zap className="h-5 w-5 text-[#00f2ff]" />
                      {t("docs.conteval.s1.rtTitle")}
                    </h3>
                    <ul className="space-y-2.5 mono text-xs text-white/80 leading-relaxed">
                      <li className="border-l-2 border-[#00f2ff] pl-3">{t("docs.conteval.s1.rtBullet1")}</li>
                      <li className="border-l-2 border-[#00ff9d] pl-3">{t("docs.conteval.s1.rtBullet2")}</li>
                      <li className="border-l-2 border-[#ffb800] pl-3">{t("docs.conteval.s1.rtBullet3")}</li>
                      <li className="border-l-2 border-[#8b5cf6] pl-3">{t("docs.conteval.s1.rtBullet4")}</li>
                    </ul>
                  </div>

                  <div className="border border-[#8b5cf6]/30 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <BarChart3 className="h-5 w-5 text-[#8b5cf6]" />
                      {t("docs.conteval.s1.signalsTitle")}
                    </h3>
                    <p className="mono text-xs text-white/75 leading-relaxed">
                      {t("docs.conteval.s1.signalsIntro")}
                    </p>
                    <div className="space-y-2.5 mono text-xs text-white/80 leading-relaxed">
                      <div className="rounded-lg border border-white/10 bg-black/50 p-3">{t("docs.conteval.s1.sig1")}</div>
                      <div className="rounded-lg border border-white/10 bg-black/50 p-3">{t("docs.conteval.s1.sig2")}</div>
                      <div className="rounded-lg border border-[#00ff9d]/25 bg-black/50 p-3">{t("docs.conteval.s1.sig3")}</div>
                      <div className="rounded-lg border border-[#00ff9d]/35 bg-black/50 p-3">{t("docs.conteval.s1.sig4")}</div>
                      <div className="rounded-lg border border-[#ffb800]/40 bg-[#ffb800]/[0.05] p-3">{t("docs.conteval.s1.sig5")}</div>
                      <div className="rounded-lg border border-red-500/35 bg-red-500/[0.05] p-3">{t("docs.conteval.s1.sig6")}</div>
                    </div>
                  </div>

                  <div className="flex justify-between pt-2">
                    <button
                      onClick={() => setActiveSection("evaluacion-continua")}
                      className="mono text-xs text-white/60 hover:text-white transition-colors"
                    >
                      ← {t("docs.conteval.backToOverview")}
                    </button>
                    <button
                      onClick={() => setActiveSection("evaluacion-ledger-podas")}
                      className="mono text-xs font-bold text-[#00f2ff] hover:text-white transition-colors"
                    >
                      {t("docs.conteval.nextSection")}: {t("docs.nav.evaluacion-ledger-podas")} →
                    </button>
                  </div>
                </div>
              )}

              {/* SUBSECCIÓN 2: UTILITY LEDGER Y LAS DOS PODAS REVERSIBLES */}
              {activeSection === "evaluacion-ledger-podas" && (
                <div className="space-y-6">
                  <button
                    onClick={() => setActiveSection("evaluacion-continua")}
                    className="inline-flex items-center gap-1.5 mono text-xs text-[#00f2ff] hover:text-white transition-colors"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t("docs.conteval.backToOverview")}
                  </button>

                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#8b5cf6]/10 text-[#8b5cf6] border border-[#8b5cf6]/30">
                        <Layers className="h-5 w-5" />
                      </div>
                      <h1 className="title-friendly text-2xl sm:text-3xl font-extrabold text-white">
                        {t("docs.conteval.s2.title")}
                      </h1>
                    </div>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.conteval.s2.subtitle")}
                    </p>
                  </div>

                  <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <CheckCircle2 className="h-5 w-5 text-[#00ff9d]" />
                      {t("docs.conteval.s2.matrixTitle")}
                    </h3>
                    <p className="mono text-xs text-white/75 leading-relaxed">
                      {t("docs.conteval.s2.matrixIntro")}
                    </p>
                    <div className="space-y-2.5 mono text-xs text-white/85 leading-relaxed">
                      <div className="rounded-lg border border-[#00ff9d]/40 bg-[#00ff9d]/[0.06] p-3.5">{t("docs.conteval.s2.rule1")}</div>
                      <div className="rounded-lg border border-[#00f2ff]/35 bg-[#00f2ff]/[0.05] p-3.5">{t("docs.conteval.s2.rule2")}</div>
                      <div className="rounded-lg border border-red-500/35 bg-red-500/[0.06] p-3.5">{t("docs.conteval.s2.rule3")}</div>
                      <div className="rounded-lg border border-white/15 bg-black/50 p-3.5">{t("docs.conteval.s2.rule4")}</div>
                    </div>
                  </div>

                  <div className="border border-[#ffb800]/35 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <AlertCircle className="h-5 w-5 text-[#ffb800]" />
                      {t("docs.conteval.s2.pruningTitle")}
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="rounded-xl border border-[#8b5cf6]/40 bg-[#8b5cf6]/[0.06] p-5 space-y-2">
                        <h4 className="mono text-xs font-bold text-[#c4b5fd]">{t("docs.conteval.s2.logicTitle")}</h4>
                        <p className="mono text-xs text-white/80 leading-relaxed">{t("docs.conteval.s2.logicBody")}</p>
                      </div>
                      <div className="rounded-xl border border-[#ffb800]/45 bg-[#ffb800]/[0.06] p-5 space-y-2">
                        <h4 className="mono text-xs font-bold text-[#fcd34d]">{t("docs.conteval.s2.physTitle")}</h4>
                        <p className="mono text-xs text-white/80 leading-relaxed">{t("docs.conteval.s2.physBody")}</p>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-between pt-2">
                    <button
                      onClick={() => setActiveSection("evaluacion-senales")}
                      className="mono text-xs text-white/60 hover:text-white transition-colors"
                    >
                      ← {t("docs.nav.evaluacion-senales")}
                    </button>
                    <button
                      onClick={() => setActiveSection("evaluacion-captura-pendientes")}
                      className="mono text-xs font-bold text-[#00f2ff] hover:text-white transition-colors"
                    >
                      {t("docs.conteval.nextSection")}: {t("docs.nav.evaluacion-captura-pendientes")} →
                    </button>
                  </div>
                </div>
              )}

              {/* SUBSECCIÓN 3: CAPTURA AUTOMÁTICA, CONTEXTO PENDIENTE Y RECOMPENSAS */}
              {activeSection === "evaluacion-captura-pendientes" && (
                <div className="space-y-6">
                  <button
                    onClick={() => setActiveSection("evaluacion-continua")}
                    className="inline-flex items-center gap-1.5 mono text-xs text-[#00f2ff] hover:text-white transition-colors"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t("docs.conteval.backToOverview")}
                  </button>

                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#00ff9d]/10 text-[#00ff9d] border border-[#00ff9d]/30">
                        <Sparkles className="h-5 w-5" />
                      </div>
                      <h1 className="title-friendly text-2xl sm:text-3xl font-extrabold text-white">
                        {t("docs.conteval.s3.title")}
                      </h1>
                    </div>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.conteval.s3.subtitle")}
                    </p>
                  </div>

                  <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <Database className="h-5 w-5 text-[#00ff9d]" />
                      {t("docs.conteval.s3.funnelTitle")}
                    </h3>
                    <p className="mono text-xs text-white/75 leading-relaxed">
                      {t("docs.conteval.s3.funnelIntro")}
                    </p>
                    <div className="space-y-3 mono text-xs text-white/80 leading-relaxed">
                      <div className="border-l-2 border-[#00f2ff] pl-3 py-1">{t("docs.conteval.s3.step1")}</div>
                      <div className="border-l-2 border-red-400 pl-3 py-1">{t("docs.conteval.s3.step2")}</div>
                      <div className="border-l-2 border-[#8b5cf6] pl-3 py-1">{t("docs.conteval.s3.step3")}</div>
                      <div className="border-l-2 border-[#00ff9d] pl-3 py-1">{t("docs.conteval.s3.step4")}</div>
                    </div>
                  </div>

                  <div className="border border-[#ffb800]/30 bg-[#0f0f14] p-6 rounded-xl space-y-3">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <Award className="h-5 w-5 text-[#ffb800]" />
                      {t("docs.conteval.s3.rewardsTitle")}
                    </h3>
                    <p className="mono text-xs text-white/80 leading-relaxed">
                      {t("docs.conteval.s3.rewardsBody")}
                    </p>
                  </div>

                  <div className="flex justify-between pt-2">
                    <button
                      onClick={() => setActiveSection("evaluacion-ledger-podas")}
                      className="mono text-xs text-white/60 hover:text-white transition-colors"
                    >
                      ← {t("docs.nav.evaluacion-ledger-podas")}
                    </button>
                    <button
                      onClick={() => setActiveSection("evaluacion-api-config")}
                      className="mono text-xs font-bold text-[#00f2ff] hover:text-white transition-colors"
                    >
                      {t("docs.conteval.nextSection")}: {t("docs.nav.evaluacion-api-config")} →
                    </button>
                  </div>
                </div>
              )}

              {/* SUBSECCIÓN 4: GUÍA PRÁCTICA — INTERFAZ WEB, RECETAS Y API REST */}
              {activeSection === "evaluacion-api-config" && (
                <div className="space-y-6">
                  <button
                    onClick={() => setActiveSection("evaluacion-continua")}
                    className="inline-flex items-center gap-1.5 mono text-xs text-[#00f2ff] hover:text-white transition-colors"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {t("docs.conteval.backToOverview")}
                  </button>

                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#ffb800]/10 text-[#ffb800] border border-[#ffb800]/30">
                        <Sliders className="h-5 w-5" />
                      </div>
                      <h1 className="title-friendly text-2xl sm:text-3xl font-extrabold text-white">
                        {t("docs.conteval.s4.title")}
                      </h1>
                    </div>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.conteval.s4.subtitle")}
                    </p>
                  </div>

                  <div className="border border-[#00ff9d]/30 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <Settings className="h-5 w-5 text-[#00ff9d]" />
                      {t("docs.conteval.s4.recipesTitle")}
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div className="rounded-xl border border-white/15 bg-black/50 p-4 space-y-2">
                        <strong className="mono text-xs text-[#00f2ff] block">{t("docs.conteval.s4.recipe1Title")}</strong>
                        <p className="mono text-xs text-white/75 leading-relaxed">{t("docs.conteval.s4.recipe1Desc")}</p>
                      </div>
                      <div className="rounded-xl border border-[#00ff9d]/35 bg-[#00ff9d]/[0.05] p-4 space-y-2">
                        <strong className="mono text-xs text-[#00ff9d] block">{t("docs.conteval.s4.recipe2Title")}</strong>
                        <p className="mono text-xs text-white/80 leading-relaxed">{t("docs.conteval.s4.recipe2Desc")}</p>
                      </div>
                      <div className="rounded-xl border border-[#ffb800]/35 bg-[#ffb800]/[0.05] p-4 space-y-2">
                        <strong className="mono text-xs text-[#ffb800] block">{t("docs.conteval.s4.recipe3Title")}</strong>
                        <p className="mono text-xs text-white/75 leading-relaxed">{t("docs.conteval.s4.recipe3Desc")}</p>
                      </div>
                    </div>
                  </div>

                  <div className="border border-[#00f2ff]/30 bg-[#0f0f14] p-6 rounded-xl space-y-4">
                    <h3 className="title-friendly text-lg font-bold text-white flex items-center gap-2">
                      <Terminal className="h-5 w-5 text-[#00f2ff]" />
                      {t("docs.conteval.s4.apiTitle")}
                    </h3>
                    <div className="rounded-lg border border-white/10 bg-black/70 p-4 space-y-2.5 mono text-xs text-white/80 leading-relaxed">
                      <p>{t("docs.conteval.s4.api1")}</p>
                      <p>{t("docs.conteval.s4.api2")}</p>
                      <p>{t("docs.conteval.s4.api3")}</p>
                      <p>{t("docs.conteval.s4.api4")}</p>
                      <p>{t("docs.conteval.s4.api5")}</p>
                      <p>{t("docs.conteval.s4.api6")}</p>
                    </div>
                  </div>

                  <div className="flex justify-between pt-2">
                    <button
                      onClick={() => setActiveSection("evaluacion-captura-pendientes")}
                      className="mono text-xs text-white/60 hover:text-white transition-colors"
                    >
                      ← {t("docs.nav.evaluacion-captura-pendientes")}
                    </button>
                    <button
                      onClick={() => setActiveSection("evaluacion-continua")}
                      className="mono text-xs font-bold text-[#ffb800] hover:text-white transition-colors"
                    >
                      {t("docs.conteval.backToOverview")} ↑
                    </button>
                  </div>
                </div>
              )}

              {/* SECCIÓN: FUTURAS ACTUALIZACIONES & VOTACIÓN */}
              {activeSection === "futuras-actualizaciones" && (
                <div className="space-y-8">
                  <div>
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#00f2ff]/10 text-[#00f2ff] border border-[#00f2ff]/30">
                        <Zap className="h-5 w-5" />
                      </div>
                      <h1 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                        {t("docs.future.title")}
                      </h1>
                    </div>
                    <p className="mono mt-2 text-sm leading-relaxed text-white/80">
                      {t("docs.future.subtitle")}
                    </p>
                  </div>

                  {/* PANEL RESUMEN DE ESTADÍSTICAS DE VOTACIÓN */}
                  <div className="rounded-2xl border border-[#00f2ff]/30 bg-gradient-to-r from-[#070d14] via-[#0b141f] to-[#070d14] p-6 shadow-2xl space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#00f2ff]/10 text-[#00f2ff] border border-[#00f2ff]/30">
                          <BarChart3 className="h-5 w-5" />
                        </div>
                        <div>
                          <h3 className="title-friendly text-base font-bold text-white">
                            {t("docs.future.voteTitle")}
                          </h3>
                          <p className="mono text-xs text-white/60">
                            {t("docs.future.voteSubtitle")}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 rounded-full border border-[#00ff9d]/30 bg-[#00ff9d]/10 px-3 py-1 text-xs mono text-[#00ff9d]">
                        <span className="h-2 w-2 rounded-full bg-[#00ff9d] animate-pulse" />
                        <span>Votación Comunitariamente Abierta</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-1">
                      <div className="rounded-xl border border-white/10 bg-black/50 p-4 space-y-1">
                        <div className="mono text-[11px] text-white/50 uppercase tracking-wider">
                          {t("docs.future.totalVotes")}
                        </div>
                        <div className="flex items-center gap-2.5">
                          <Vote className="h-5 w-5 text-[#00f2ff]" />
                          <span className="title-friendly text-2xl font-black text-white">
                            {totalVotesCount.toLocaleString()}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-lg border border-white/10 bg-black/50 p-4 space-y-1">
                        <div className="mono text-[11px] text-white/50 uppercase tracking-wider">
                          {t("docs.future.leader")}
                        </div>
                        <div className="flex items-center gap-2.5">
                          <Flame className={`h-5 w-5 ${leaderId ? "text-[#ffb800]" : "text-white/30"}`} />
                          <span className={`title-friendly text-sm font-bold truncate ${leaderId ? "text-[#ffb800]" : "text-white/40"}`}>
                            {leaderId ? t(`docs.future.${leaderId}.title`).replace(/^\d+\.\s*/, '') : "Sin votos aún (Sé el primero)"}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-lg border border-white/10 bg-black/50 p-4 space-y-1 sm:col-span-2 lg:col-span-1">
                        <div className="mono text-[11px] text-white/50 uppercase tracking-wider">
                          Tu Estado de Voto
                        </div>
                        <div className="flex items-center gap-2.5">
                          <CheckCircle2 className={`h-5 w-5 ${userVote ? "text-[#00ff9d]" : "text-white/30"}`} />
                          <span className={`title-friendly text-xs font-bold ${userVote ? "text-[#00ff9d]" : "text-white/50"}`}>
                            {userVote ? t(`docs.future.${userVote}.tag`) : "Aún no has votado"}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* LISTADO DE TARJETAS DE ACTUALIZACIÓN CON SISTEMA DE VOTACIÓN */}
                  <div className="space-y-6 pt-2">
                    {[
                      { id: "item1", icon: Coins, color: "#00f2ff" },
                      { id: "item2", icon: Network, color: "#8b5cf6" },
                      { id: "item3", icon: Sparkles, color: "#00ff9d" },
                      { id: "item5", icon: Cpu, color: "#ff2a6d" },
                    ].map((feature) => {
                      const Icon = feature.icon;
                      const count = votes[feature.id] || 0;
                      const percentage = totalVotesCount > 0 ? ((count / totalVotesCount) * 100).toFixed(1) : "0.0";
                      const isUserVoted = userVote === feature.id;
                      const isLeader = leaderId !== null && leaderId === feature.id;

                      return (
                        <div
                          key={feature.id}
                          className={`rounded-2xl border transition-all p-6 space-y-4 ${
                            isUserVoted
                              ? "border-[#00ff9d] bg-[#00ff9d]/[0.04] shadow-[0_0_25px_rgba(0,255,157,0.15)]"
                              : "border-white/10 bg-[#0f0f14] hover:border-white/20"
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-4">
                            <div className="flex items-start gap-3.5">
                              <div
                                className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl border border-white/10"
                                style={{ backgroundColor: `${feature.color}15`, color: feature.color }}
                              >
                                <Icon className="h-6 w-6" />
                              </div>

                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className="mono text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded border"
                                    style={{
                                      backgroundColor: `${feature.color}15`,
                                      borderColor: `${feature.color}40`,
                                      color: feature.color,
                                    }}
                                  >
                                    {t(`docs.future.${feature.id}.tag`)}
                                  </span>

                                  {isLeader && (
                                    <span className="mono text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded border border-[#ffb800]/50 bg-[#ffb800]/20 text-[#ffb800] flex items-center gap-1">
                                      <Flame className="h-3 w-3" />
                                      {t("docs.future.badgeLeader")}
                                    </span>
                                  )}
                                </div>

                                <h3 className="title-friendly text-lg sm:text-xl font-bold text-white">
                                  {t(`docs.future.${feature.id}.title`)}
                                </h3>
                                <p className="mono text-xs font-semibold text-[#00f2ff]">
                                  {t(`docs.future.${feature.id}.subtitle`)}
                                </p>
                              </div>
                            </div>

                            {/* BOTÓN DE VOTACIÓN */}
                            <button
                              onClick={() => handleVote(feature.id)}
                              data-clarity-label={`btn-vote-future-${feature.id}`}
                              className={`mono text-xs font-bold px-4 py-2.5 rounded-xl border transition-all flex items-center gap-2 cursor-pointer ${
                                isUserVoted
                                  ? "bg-[#00ff9d] text-black border-[#00ff9d] shadow-[0_0_15px_rgba(0,255,157,0.4)]"
                                  : "bg-white/5 text-white border-white/10 hover:bg-[#00f2ff]/10 hover:border-[#00f2ff]/40 hover:text-[#00f2ff]"
                              }`}
                            >
                              {isUserVoted ? (
                                <>
                                  <CheckCircle2 className="h-4 w-4" />
                                  <span>{t("docs.future.btnVoted")}</span>
                                </>
                              ) : (
                                <>
                                  <ThumbsUp className="h-4 w-4" />
                                  <span>{t("docs.future.btnVote")}</span>
                                </>
                              )}
                            </button>
                          </div>

                          <p className="mono text-xs leading-relaxed text-white/80 border-t border-white/5 pt-3">
                            {t(`docs.future.${feature.id}.desc`)}
                          </p>

                          {/* BARRA DE PROGRESO Y ESTADÍSTICAS */}
                          <div className="space-y-2 pt-1">
                            <div className="flex items-center justify-between mono text-xs">
                              <span className="text-white/60">
                                {count.toLocaleString()} {t("docs.future.votesCount")}
                              </span>
                              <span className="font-bold text-[#00f2ff]">
                                {percentage}% {t("docs.future.percentage")}
                              </span>
                            </div>

                            <div className="h-2.5 w-full rounded-full bg-black/60 overflow-hidden border border-white/5">
                              <div
                                className="h-full rounded-full transition-all duration-500"
                                style={{
                                  width: `${percentage}%`,
                                  backgroundColor: feature.color,
                                  boxShadow: `0 0 10px ${feature.color}80`,
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* VISIÓN DEL PROYECTO: COMUNIDAD */}
              {activeSection === "vision-comunidad" && (
                <div className="space-y-6">
                  <div className="border-b border-white/10 pb-4">
                    <span className="mono text-[10px] font-extrabold uppercase tracking-widest text-[#8b5cf6]">
                      &gt;&gt; {t("docs.cat.visionProyecto")}
                    </span>
                    <h1 className="title-friendly mt-1 text-3xl sm:text-4xl font-extrabold text-white flex items-center gap-3">
                      <Users className="h-7 w-7 text-[#8b5cf6]" />
                      {t("docs.vision.community.title")}
                    </h1>
                  </div>

                  <div className="rounded-2xl border border-[#8b5cf6]/35 bg-[#0f0f16] p-6 sm:p-8 space-y-4 shadow-xl">
                    <p className="mono text-xs sm:text-sm leading-relaxed text-white/85">
                      {t("docs.vision.community.p1")}
                    </p>
                    <p className="mono text-xs sm:text-sm leading-relaxed text-white/80">
                      {t("docs.vision.community.p2")}
                    </p>
                    <div className="pt-2 space-y-2">
                      <p className="mono text-xs sm:text-sm font-bold text-[#00f2ff]">
                        {t("docs.vision.community.listTitle")}
                      </p>
                      <ol className="mono text-xs sm:text-sm leading-relaxed text-white/85 space-y-2 pl-4 list-decimal">
                        <li>{t("docs.vision.community.item1")}</li>
                        <li>{t("docs.vision.community.item2")}</li>
                      </ol>
                    </div>
                  </div>
                </div>
              )}

              {/* VISIÓN DEL PROYECTO: PRECIOS */}
              {activeSection === "vision-precios" && (
                <div className="space-y-6">
                  <div className="border-b border-white/10 pb-4">
                    <span className="mono text-[10px] font-extrabold uppercase tracking-widest text-[#ffb800]">
                      &gt;&gt; {t("docs.cat.visionProyecto")}
                    </span>
                    <h1 className="title-friendly mt-1 text-3xl sm:text-4xl font-extrabold text-white flex items-center gap-3">
                      <Coins className="h-7 w-7 text-[#ffb800]" />
                      {t("docs.vision.pricing.title")}
                    </h1>
                  </div>

                  <div className="rounded-2xl border border-[#ffb800]/35 bg-[#0f0f16] p-6 sm:p-8 space-y-4 shadow-xl">
                    <p className="mono text-xs sm:text-sm leading-relaxed text-white/85">
                      {t("docs.vision.pricing.p1")}
                    </p>
                    <p className="mono text-xs sm:text-sm leading-relaxed text-white/80">
                      {t("docs.vision.pricing.p2")}
                    </p>
                  </div>
                </div>
              )}

              {/* VISIÓN DEL PROYECTO: ESTRATEGIA */}
              {activeSection === "vision-estrategia" && (
                <div className="space-y-6">
                  <div className="border-b border-white/10 pb-4">
                    <span className="mono text-[10px] font-extrabold uppercase tracking-widest text-[#00ff9d]">
                      &gt;&gt; {t("docs.cat.visionProyecto")}
                    </span>
                    <h1 className="title-friendly mt-1 text-3xl sm:text-4xl font-extrabold text-white flex items-center gap-3">
                      <Target className="h-7 w-7 text-[#00ff9d]" />
                      {t("docs.vision.strategy.title")}
                    </h1>
                  </div>

                  <div className="rounded-2xl border border-[#00ff9d]/35 bg-[#0f0f16] p-6 sm:p-8 space-y-4 shadow-xl">
                    <p className="mono text-xs sm:text-sm leading-relaxed text-white/85">
                      {t("docs.vision.strategy.p1")}
                    </p>
                    <div className="pt-2 space-y-2">
                      <p className="mono text-xs sm:text-sm font-bold text-[#00ff9d]">
                        {t("docs.vision.strategy.listTitle")}
                      </p>
                      <ol className="mono text-xs sm:text-sm leading-relaxed text-white/85 space-y-2 pl-4 list-decimal">
                        <li>{t("docs.vision.strategy.item1")}</li>
                        <li>{t("docs.vision.strategy.item2")}</li>
                      </ol>
                    </div>
                  </div>
                </div>
              )}

              {/* OTRAS SECCIONES EN DESARROLLO */}
              {activeSection !== "introduccion" &&
                activeSection !== "manual-usuario" &&
                activeSection !== "vista-tecnica" &&
                activeSection !== "vista-contribuidor" &&
                activeSection !== "vista-consumidor" &&
                activeSection !== "crear-nodo" &&
                activeSection !== "crear-mcp" &&
                activeSection !== "benchmarks-comunitarios" &&
                activeSection !== "ragas-metrics" &&
                activeSection !== "economia-interna" &&
                activeSection !== "campanas-experto" &&
                activeSection !== "que-es-rag-node" &&
                activeSection !== "ingesta-recuperacion" &&
                activeSection !== "evaluacion-continua" &&
                activeSection !== "evaluacion-senales" &&
                activeSection !== "evaluacion-ledger-podas" &&
                activeSection !== "evaluacion-captura-pendientes" &&
                activeSection !== "evaluacion-api-config" &&
                activeSection !== "futuras-actualizaciones" &&
                activeSection !== "vision-comunidad" &&
                activeSection !== "vision-precios" &&
                activeSection !== "vision-estrategia" && (
                  <div className="space-y-6">
                    <h1 className="title-friendly text-3xl font-extrabold text-white capitalize">
                      {activeSection.replace("-", " ")}
                    </h1>
                    <p className="mono text-sm leading-relaxed text-white/80">
                      Sección en desarrollo técnico. Esta especificación define las reglas de comunicación del módulo <code className="text-[#00f2ff]">{activeSection}</code> en el protocolo Solertis.
                    </p>

                    <div className="rounded-lg border border-white/10 bg-black/80 p-5 mono text-xs text-white/70 space-y-2">
                      <div className="flex items-center gap-2 text-[#00f2ff]">
                        <Code2 className="h-4 w-4" />
                        <span>ESPECIFICACIÓN DE ENDPOINTS & ESQUEMAS</span>
                      </div>
                      <p>// Los esquemas de payload y respuestas están sincronizados con Supabase Auth y Neo4j Graph.</p>
                    </div>
                  </div>
                )}

              {/* SECCIÓN DE FEEDBACK ÚTIL */}
              <div className="border-t border-white/10 pt-6 flex flex-col sm:flex-row items-center justify-between gap-4">
                <span className="mono text-xs text-white/50">
                  {t("docs.feedback.question")}
                </span>

                <div className="flex items-center gap-3">
                  <button
                    onClick={() => {
                      if (!requireAuth("guest.reason.docsFeedback")) return;
                      setFeedbackGiven(true);
                      trackClarityEvent("docs_feedback_positive");
                      submitDocsFeedback(activeSection, true).catch(() => {});
                    }}
                    data-clarity-label="btn-docs-feedback-positive"
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs mono transition-all ${
                      feedbackGiven === true
                        ? "bg-[#00ff9d]/20 text-[#00ff9d] border border-[#00ff9d]"
                        : "bg-black/40 text-white/60 hover:text-white border border-white/10"
                    }`}
                  >
                    <ThumbsUp className="h-3.5 w-3.5" /> {t("docs.feedback.yes")}
                  </button>
                  <button
                    onClick={() => {
                      if (!requireAuth("guest.reason.docsFeedback")) return;
                      setFeedbackGiven(false);
                      trackClarityEvent("docs_feedback_negative");
                      submitDocsFeedback(activeSection, false).catch(() => {});
                    }}
                    data-clarity-label="btn-docs-feedback-negative"
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs mono transition-all ${
                      feedbackGiven === false
                        ? "bg-[#ff2a6d]/20 text-[#ff2a6d] border border-[#ff2a6d]"
                        : "bg-black/40 text-white/60 hover:text-white border border-white/10"
                    }`}
                  >
                    <ThumbsDown className="h-3.5 w-3.5" /> {t("docs.feedback.no")}
                  </button>
                </div>
              </div>
            </div>
          </main>
        </div>
      </div>

      <Footer />
    </div>
  );
}
