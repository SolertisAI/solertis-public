/**
 * SOLERTIS — Extractor de texto PDF 100% en el navegador (Opción A).
 *
 * Usa `pdfjs-dist` con su Web Worker empaquetado localmente (sin CDN externo)
 * para extraer la capa de texto página por página. El resultado se asigna a
 * `content` de la fuente estática, de modo que:
 *   - En modo Edge AI se vectoriza localmente con `edgeAiEmbedder.ts`.
 *   - En modo Cloud/Neo4j se envía como texto plano al backend, que extrae
 *     conceptos/relaciones del grafo y/o genera vectores.
 *
 * Limitación conocida: PDFs escaneados sin capa de texto (sólo imágenes)
 * devuelven texto vacío → se marca `scannedPagesWithoutText` para avisar al usuario.
 */

export const MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB de binario
export const MAX_EXTRACTED_CHARS = 4_000_000; // ~4 MB de texto (bajo el límite JSON de 5 MB del backend)

export interface PdfExtractionResult {
  text: string;
  pageCount: number;
  charCount: number;
  scannedPagesWithoutText: number;
  truncated: boolean;
}

export class PdfExtractionError extends Error {
  code: "PDF_TOO_LARGE" | "PDF_INVALID" | "PDF_NO_TEXT" | "PDF_ENCRYPTED" | "PDF_UNKNOWN";
  constructor(code: PdfExtractionError["code"], message: string) {
    super(message);
    this.name = "PdfExtractionError";
    this.code = code;
  }
}

export function isPdfFile(file: { name?: string; type?: string }): boolean {
  return (
    (file.type || "").toLowerCase() === "application/pdf" ||
    (file.name || "").toLowerCase().endsWith(".pdf")
  );
}

/** Verifica la firma mágica `%PDF-` antes de entregar el binario a pdf.js. */
export function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

type PdfJsModule = typeof import("pdfjs-dist");
let pdfjsPromise: Promise<PdfJsModule> | null = null;

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      if (typeof window !== "undefined" && !pdfjs.GlobalWorkerOptions.workerSrc) {
        // Worker empaquetado por el bundler (same-origin, compatible con CSP `worker-src 'self' blob:`).
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/build/pdf.worker.min.mjs",
          import.meta.url,
        ).toString();
      }
      return pdfjs;
    })().catch((err) => {
      pdfjsPromise = null;
      throw err;
    });
  }
  return pdfjsPromise;
}

interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
}

/** Convierte los items de texto de una página en líneas legibles. */
export function joinPageTextItems(items: TextItemLike[]): string {
  let out = "";
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    out += item.str;
    out += item.hasEOL ? "\n" : item.str.endsWith(" ") ? "" : " ";
  }
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extrae el texto de un archivo PDF en el navegador.
 * @param onProgress callback opcional (página actual, total).
 */
export async function extractTextFromPdf(
  file: File | Blob,
  onProgress?: (page: number, total: number) => void,
): Promise<PdfExtractionResult> {
  if (file.size > MAX_PDF_BYTES) {
    throw new PdfExtractionError(
      "PDF_TOO_LARGE",
      `El PDF supera el tamaño máximo permitido (${Math.round(MAX_PDF_BYTES / 1024 / 1024)} MB).`,
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasPdfMagicBytes(bytes)) {
    throw new PdfExtractionError("PDF_INVALID", "El archivo no es un PDF válido (firma %PDF- ausente).");
  }

  const pdfjs = await loadPdfJs();

  let doc: Awaited<ReturnType<PdfJsModule["getDocument"]>["promise"]>;
  try {
    doc = await pdfjs.getDocument({
      data: bytes,
      disableFontFace: true,
      useSystemFonts: false,
    }).promise;
  } catch (err: unknown) {
    const name = (err as { name?: string })?.name || "";
    if (name === "PasswordException") {
      throw new PdfExtractionError("PDF_ENCRYPTED", "El PDF está protegido con contraseña.");
    }
    throw new PdfExtractionError(
      "PDF_INVALID",
      `No se pudo abrir el PDF: ${(err as Error)?.message || String(err)}`,
    );
  }

  const pageTexts: string[] = [];
  let totalChars = 0;
  let scannedPagesWithoutText = 0;
  let truncated = false;

  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const pageText = joinPageTextItems(content.items as TextItemLike[]);
      page.cleanup();

      if (!pageText) {
        scannedPagesWithoutText++;
      } else {
        const remaining = MAX_EXTRACTED_CHARS - totalChars;
        if (pageText.length > remaining) {
          pageTexts.push(pageText.slice(0, Math.max(0, remaining)));
          totalChars = MAX_EXTRACTED_CHARS;
          truncated = true;
          onProgress?.(p, doc.numPages);
          break;
        }
        pageTexts.push(pageText);
        totalChars += pageText.length;
      }
      onProgress?.(p, doc.numPages);
    }
  } finally {
    await doc.destroy().catch(() => {});
  }

  const text = pageTexts.join("\n\n").trim();
  if (!text) {
    throw new PdfExtractionError(
      "PDF_NO_TEXT",
      "El PDF no contiene texto seleccionable (posiblemente es un documento escaneado). Se requiere OCR.",
    );
  }

  return {
    text,
    pageCount: doc.numPages,
    charCount: text.length,
    scannedPagesWithoutText,
    truncated,
  };
}

/**
 * Lee cualquier archivo soportado como texto: PDFs vía pdf.js y el resto como UTF-8.
 */
export async function readSourceFileAsText(
  file: File,
  onProgress?: (page: number, total: number) => void,
): Promise<{ text: string; pdf?: PdfExtractionResult }> {
  if (isPdfFile(file)) {
    const pdf = await extractTextFromPdf(file, onProgress);
    return { text: pdf.text, pdf };
  }
  return { text: await file.text() };
}
