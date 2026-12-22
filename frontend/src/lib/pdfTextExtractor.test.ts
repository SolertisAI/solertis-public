import { describe, it, expect, vi } from "vitest";
import {
  isPdfFile,
  hasPdfMagicBytes,
  joinPageTextItems,
  extractTextFromPdf,
  readSourceFileAsText,
  PdfExtractionError,
} from "./pdfTextExtractor";

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(({ data }: { data: Uint8Array }) => {
    const str = new TextDecoder().decode(data);
    if (str.includes("SCANNED_EMPTY")) {
      return {
        promise: Promise.resolve({
          numPages: 2,
          getPage: async () => ({
            getTextContent: async () => ({ items: [] }),
            cleanup: () => {},
          }),
          destroy: async () => {},
        }),
      };
    }
    return {
      promise: Promise.resolve({
        numPages: 2,
        getPage: async (pageNum: number) => ({
          getTextContent: async () => ({
            items: [
              { str: `Página ${pageNum}:`, hasEOL: false },
              { str: "Contenido normativo de Solertis GraphRAG.", hasEOL: true },
            ],
          }),
          cleanup: () => {},
        }),
        destroy: async () => {},
      }),
    };
  }),
}));

describe("pdfTextExtractor (Opción A — cliente)", () => {
  it("detecta correctamente archivos PDF por MIME o extensión", () => {
    expect(isPdfFile({ name: "Ley.PDF", type: "" })).toBe(true);
    expect(isPdfFile({ name: "doc", type: "application/pdf" })).toBe(true);
    expect(isPdfFile({ name: "notas.md", type: "text/markdown" })).toBe(false);
  });

  it("verifica los magic bytes %PDF-", () => {
    const valid = new TextEncoder().encode("%PDF-1.7 fake body");
    const invalid = new TextEncoder().encode("HELLO WORLD");
    expect(hasPdfMagicBytes(valid)).toBe(true);
    expect(hasPdfMagicBytes(invalid)).toBe(false);
  });

  it("une items de texto respetando saltos de línea y espacios", () => {
    const joined = joinPageTextItems([
      { str: "Título", hasEOL: true },
      { str: "Primera", hasEOL: false },
      { str: "oración.", hasEOL: true },
    ]);
    expect(joined).toBe("Título\nPrimera oración.");
  });

  it("extrae texto multi-página de un PDF válido y rechaza binarios sin firma %PDF-", async () => {
    const validBytes = new TextEncoder().encode("%PDF-1.7 contenido simulado");
    const pdfFile = new File([validBytes], "normativa.pdf", { type: "application/pdf" });

    const progressCalls: [number, number][] = [];
    const { text, pdf } = await readSourceFileAsText(pdfFile, (p, t) => progressCalls.push([p, t]));

    expect(pdf?.pageCount).toBe(2);
    expect(text).toContain("Página 1: Contenido normativo de Solertis GraphRAG.");
    expect(text).toContain("Página 2: Contenido normativo de Solertis GraphRAG.");
    expect(progressCalls).toEqual([
      [1, 2],
      [2, 2],
    ]);

    const fakePdf = new File([new TextEncoder().encode("no soy un pdf")], "falso.pdf", {
      type: "application/pdf",
    });
    await expect(extractTextFromPdf(fakePdf)).rejects.toThrow(PdfExtractionError);
  });

  it("lanza error claro PDF_NO_TEXT cuando el PDF es escaneado sin texto seleccionable", async () => {
    const scannedBytes = new TextEncoder().encode("%PDF-1.7 SCANNED_EMPTY");
    const scannedFile = new File([scannedBytes], "escaneado.pdf", { type: "application/pdf" });

    await expect(extractTextFromPdf(scannedFile)).rejects.toMatchObject({
      code: "PDF_NO_TEXT",
    });
  });
});
