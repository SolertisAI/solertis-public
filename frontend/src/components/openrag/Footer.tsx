import Link from "next/link";
import { useLanguage } from "@/context/LanguageContext";

export function Footer() {
  const { t } = useLanguage();

  return (
    <footer className="mt-auto border-t border-white/5 bg-[#050506] py-6">
      <div className="w-full flex flex-col items-center justify-between gap-3 px-4 md:flex-row md:px-12 lg:px-16 xl:px-20">
        <div className="mono flex flex-wrap items-center gap-3 text-[9px] uppercase tracking-widest text-white/40">
          <span>
            {t("footer.protocol")}:{" "}
            <span className="text-[var(--accent-cyan)]">STEALTH_NODE</span>
          </span>
          <span>·</span>
          <span>
            {t("footer.mode")}: <span className="text-white">NIGHT_VISION</span>
          </span>
          <span>·</span>
          <span>
            {t("footer.phase")}: <span className="text-[var(--accent-green)]">5/6</span>
          </span>
        </div>
        <div className="mono flex flex-wrap items-center gap-3 text-[9px] uppercase tracking-widest">
          <div className="flex items-center gap-2">
            <a
              href="https://www.youtube.com/@SolertisAI"
              target="_blank"
              rel="noopener noreferrer"
              title="YouTube @SolertisAI"
              aria-label="Canal de YouTube Solertis AI"
              data-clarity-label="footer-btn-youtube"
              className="text-white/40 hover:text-[#ff0000] hover:bg-[#ff0000]/10 border border-transparent hover:border-[#ff0000]/30 rounded-lg p-1 transition-all inline-flex items-center justify-center"
            >
              <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
              </svg>
            </a>
            <a
              href="https://x.com/SolertisAI"
              target="_blank"
              rel="noopener noreferrer"
              title="X @SolertisAI"
              aria-label="Página de X (Twitter) Solertis"
              data-clarity-label="footer-btn-x-twitter"
              className="text-white/40 hover:text-[#00f2ff] hover:bg-[#00f2ff]/10 border border-transparent hover:border-[#00f2ff]/30 rounded-lg p-1 transition-all inline-flex items-center justify-center"
            >
              <svg className="h-3.5 w-3.5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
              </svg>
            </a>
          </div>
          <span className="text-white/10">·</span>
          <Link
            href="/early-adopter"
            className="text-[#00ff9d]/70 hover:text-[#00ff9d] transition-colors"
          >
            {t("footer.donations")}
          </Link>
          <span className="text-white/10">·</span>
          <Link
            href="/terminos"
            className="text-white/30 hover:text-[var(--accent-cyan)] transition-colors"
          >
            {t("footer.terms")}
          </Link>
          <span className="text-white/10">·</span>
          <span className="text-white/20">
            {"// portal_v17 // MIDNIGHT_RAG // "}
            <span className="text-[var(--accent-cyan)]">ONLINE</span>
          </span>
        </div>
      </div>
    </footer>
  );
}
