"use client";

import Link from "next/link";
import { Brain, Wrench, Settings, ArrowLeft } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useLanguage } from "@/context/LanguageContext";

export default function CreateSelectorPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const { t } = useLanguage();

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/?auth=1&returnTo=%2Fcreate");
    }
  }, [user, loading, router]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-black">
        <div className="h-8 w-8 animate-pulse rounded-full bg-white/10" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-black px-6">
      <div className="w-full max-w-3xl">
        <Link
          href="/"
          className="mono mb-8 inline-flex items-center gap-2 text-xs uppercase tracking-widest text-white/30 hover:text-white/60 transition-colors"
        >
          <ArrowLeft className="h-3 w-3" /> {t("create.selector.back")}
        </Link>

        <div className="mb-12 text-center">
          <h1 className="mono text-3xl font-bold uppercase tracking-widest text-white">
            {t("create.selector.title")}
          </h1>
          <p className="mt-3 text-sm text-white/40">
            {t("create.selector.subtitle")}
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-3">
          <Link
            href="/create/rag"
            className="group rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center transition-all hover:border-[var(--accent-cyan)]/30 hover:bg-white/[0.04]"
          >
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-xl bg-[var(--accent-cyan)]/10">
              <Brain className="h-7 w-7 text-[var(--accent-cyan)]" />
            </div>
            <h2 className="mono mb-3 text-lg font-bold uppercase tracking-wider text-white/80">
              {t("create.selector.ragTitle")}
            </h2>
            <p className="text-xs leading-relaxed text-white/40">
              {t("create.selector.ragDesc")}
            </p>
          </Link>

          <Link
            href="/create/mcp"
            className="group rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center transition-all hover:border-[var(--accent-cyan)]/30 hover:bg-white/[0.04]"
          >
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-xl bg-[var(--accent-cyan)]/10">
              <Wrench className="h-7 w-7 text-[var(--accent-cyan)]" />
            </div>
            <h2 className="mono mb-3 text-lg font-bold uppercase tracking-wider text-white/80">
              {t("create.selector.mcpTitle")}
            </h2>
            <p className="text-xs leading-relaxed text-white/40">
              {t("create.selector.mcpDesc")}
            </p>
          </Link>

          <div className="group relative cursor-not-allowed rounded-2xl border border-white/5 bg-white/[0.01] p-8 text-center opacity-60">
            <div className="absolute right-4 top-4 rounded bg-white/5 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white/30">
              {t("create.selector.comingSoon")}
            </div>
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-xl bg-white/5">
              <Settings className="h-7 w-7 text-white/20" />
            </div>
            <h2 className="mono mb-3 text-lg font-bold uppercase tracking-wider text-white/40">
              {t("create.selector.factoryTitle")}
            </h2>
            <p className="text-xs leading-relaxed text-white/20">
              {t("create.selector.factoryDesc")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
