import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#050506] px-4 text-center text-[#e0e0e0]">
      <div className="w-full max-w-md rounded-lg border border-white/10 bg-[#0f0f12] p-8">
        <p className="mono text-[10px] font-bold uppercase tracking-widest text-[#00f2ff]">
          SOLERTIS // HTTP_404
        </p>
        <h1 className="pixel-clean mt-3 text-2xl font-bold uppercase tracking-wide text-white">
          404 No encontrado
        </h1>
        <p className="mt-3 mono text-xs leading-relaxed text-white/60">
          La ruta solicitada no existe o fue movida.
        </p>
        <div className="mt-6">
          <Link
            href="/"
            className="inline-block rounded border border-[#00f2ff]/50 bg-[#00f2ff]/10 px-4 py-2 mono text-xs font-bold uppercase tracking-wider text-[#00f2ff] transition-colors hover:bg-[#00f2ff]/20"
          >
            Volver al inicio
          </Link>
        </div>
      </div>
    </div>
  );
}
