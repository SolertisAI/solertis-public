/**
 * SOLERTIS — Estrategia Cliente Multi-Formato y Detección de Ingesta Masiva.
 *
 * Trabaja contra la interfaz `IClientFormatExtractorStrategy` para leer archivos
 * heterogéneos en el navegador (.pdf, .md, .txt, .json, .xml, .csv, .csv.gz, .xlsx, .zip)
 * usando APIs estándar Web (`DecompressionStream`, `pdfjs-dist`) y detectar peticiones
 * de ingesta masiva recomendando el modo `smart_massive`.
 */

import { isPdfFile, extractTextFromPdf, type PdfExtractionResult } from "./pdfTextExtractor";

export interface ClientSourceSummary {
  id: string;
  fileName: string;
  name: string;
  content?: string;
}

export interface MassiveIngestionAnalysis {
  isMassive: boolean;
  reasons: string[];
  totalChars: number;
  estimatedStandardChunks: number;
  estimatedCuratedChunks: number;
  reductionPercent: number;
  duplicateFiles: string[];
  structuredFormats: string[];
}

export interface IClientFormatExtractorStrategy {
  canHandle(file: File): boolean;
  extractText(
    file: File,
    onProgress?: (page: number, total: number) => void,
  ): Promise<{ text: string; pdf?: PdfExtractionResult; formatNote?: string }>;
}

export const MAX_ZIP_ENTRIES = 200;
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 15 * 1024 * 1024;

export async function decompressBytes(
  compressedBytes: Uint8Array,
  format: "gzip" | "deflate-raw",
  maxBytes = MAX_TOTAL_UNCOMPRESSED_BYTES,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Tu navegador no soporta DecompressionStream para descomprimir archivos en cliente.");
  }
  if (maxBytes < 0) {
    throw new Error(`Descompresión abortada: excede el límite seguro de ${Math.max(0, maxBytes)} bytes.`);
  }

  const ds = new DecompressionStream(format);
  const sourceStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(compressedBytes);
      controller.close();
    },
  });
  const reader = sourceStream
    .pipeThrough(ds as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
    .getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel("Uncompressed byte limit exceeded");
        } catch {
          // Ignorar errores secundarios al cancelar un stream ya excedido
        }
        throw new Error(`Descompresión abortada: excede el límite seguro de ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // El reader ya pudo haber sido liberado o cancelado
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function stripSimpleXml(xml: string): string {
  return xml
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export async function extractZipEntriesInBrowser(
  bytes: Uint8Array,
  maxBytes = MAX_TOTAL_UNCOMPRESSED_BYTES,
  maxEntries = MAX_ZIP_ENTRIES,
): Promise<Array<{ name: string; data: Uint8Array }>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const minPos = Math.max(0, bytes.byteLength - 65558);
  for (let i = bytes.byteLength - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];

  const diskEntries = view.getUint16(eocd + 10, true);
  const totalEntries = view.getUint16(eocd + 12, true);
  const count = Math.max(diskEntries, totalEntries);
  if (count > maxEntries) {
    throw new Error(
      `Extracción ZIP abortada: excede el límite seguro de ${maxEntries} entradas (${count}).`,
    );
  }

  let ptr = view.getUint32(eocd + 16, true);
  const out: Array<{ name: string; data: Uint8Array }> = [];
  let totalUncompressedBytes = 0;
  const dec = new TextDecoder("utf-8");

  for (let idx = 0; idx < count && ptr >= 0 && ptr + 46 <= bytes.byteLength; idx++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);

    if (ptr + 46 + nameLen > bytes.byteLength) {
      throw new Error("Archivo ZIP inválido: cabecera central truncada.");
    }

    const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;

    if (localOffset < 0 || localOffset + 30 > bytes.byteLength) {
      throw new Error(`Archivo ZIP inválido: offset local fuera de rango para "${name}".`);
    }

    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    if (compSize < 0 || start < localOffset + 30 || start + compSize > bytes.byteLength) {
      throw new Error(`Archivo ZIP inválido: límites de entrada fuera de rango para "${name}".`);
    }

    const remainingBudget = maxBytes - totalUncompressedBytes;
    if (remainingBudget < 0) {
      throw new Error(`Descompresión abortada: excede el límite seguro acumulado de ${maxBytes} bytes.`);
    }

    const compSlice = bytes.subarray(start, start + compSize);
    let entryBytes: Uint8Array | null = null;

    if (method === 0) {
      if (compSlice.byteLength > remainingBudget) {
        throw new Error(`Descompresión abortada: excede el límite seguro acumulado de ${maxBytes} bytes.`);
      }
      entryBytes = compSlice;
    } else if (method === 8) {
      entryBytes = await decompressBytes(compSlice, "deflate-raw", remainingBudget);
    }

    if (entryBytes) {
      totalUncompressedBytes += entryBytes.byteLength;
      if (totalUncompressedBytes > maxBytes) {
        throw new Error(`Descompresión abortada: excede el límite seguro acumulado de ${maxBytes} bytes.`);
      }
      out.push({ name, data: entryBytes });
    }
  }
  return out;
}

class PdfStrategy implements IClientFormatExtractorStrategy {
  canHandle(file: File): boolean {
    return isPdfFile(file);
  }
  async extractText(file: File, onProgress?: (page: number, total: number) => void) {
    const pdf = await extractTextFromPdf(file, onProgress);
    return { text: pdf.text, pdf };
  }
}

class GzipTextStrategy implements IClientFormatExtractorStrategy {
  canHandle(file: File): boolean {
    return file.name.toLowerCase().endsWith(".gz");
  }
  async extractText(file: File) {
    const raw = new Uint8Array(await file.arrayBuffer());
    const unpacked = await decompressBytes(raw, "gzip");
    const text = new TextDecoder("utf-8").decode(unpacked).slice(0, 4_000_000);
    return { text, formatNote: "GZIP descomprimido en navegador" };
  }
}

class XlsxStrategy implements IClientFormatExtractorStrategy {
  canHandle(file: File): boolean {
    return file.name.toLowerCase().endsWith(".xlsx");
  }
  async extractText(file: File) {
    const raw = new Uint8Array(await file.arrayBuffer());
    const entries = await extractZipEntriesInBrowser(raw);
    const dec = new TextDecoder("utf-8");
    const ssEntry = entries.find((e) => e.name === "xl/sharedStrings.xml");
    const shared: string[] = [];
    if (ssEntry) {
      const ssXml = dec.decode(ssEntry.data);
      const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(ssXml)) !== null) shared.push(stripSimpleXml(m[1]));
    }
    const rows: string[] = [];
    for (const sh of entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))) {
      const xml = dec.decode(sh.data);
      const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(xml)) !== null) {
        const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
        const cells: string[] = [];
        let cm: RegExpExecArray | null;
        while ((cm = cellRe.exec(rm[1])) !== null) {
          const isStr = /\bt="s"/.test(cm[1]);
          const vm = cm[2].match(/<v>([\s\S]*?)<\/v>/) || cm[2].match(/<is>([\s\S]*?)<\/is>/);
          if (!vm) continue;
          const v = stripSimpleXml(vm[1]);
          cells.push(isStr ? (shared[Number(v)] ?? v) : v);
        }
        const line = cells.filter(Boolean).join(" | ");
        if (line.length > 2) rows.push(line);
      }
    }
    return {
      text: rows.join("\n").slice(0, 4_000_000),
      formatNote: `Hoja XLSX procesada (${rows.length.toLocaleString()} filas)`,
    };
  }
}

class ZipStrategy implements IClientFormatExtractorStrategy {
  canHandle(file: File): boolean {
    return file.name.toLowerCase().endsWith(".zip");
  }
  async extractText(file: File) {
    const raw = new Uint8Array(await file.arrayBuffer());
    const entries = await extractZipEntriesInBrowser(raw);
    const dec = new TextDecoder("utf-8");
    const blocks: string[] = [];
    for (const e of entries) {
      if (/\.(png|jpg|jpeg|gif|webp|exe|dll|so)$/i.test(e.name)) continue;
      blocks.push(`--- ARCHIVO: ${e.name} ---\n${dec.decode(e.data)}`);
    }
    return {
      text: blocks.join("\n\n").slice(0, 4_000_000),
      formatNote: `Archivo ZIP procesado (${blocks.length} documentos internos)`,
    };
  }
}

class PlainUtf8Strategy implements IClientFormatExtractorStrategy {
  canHandle(): boolean {
    return true;
  }
  async extractText(file: File) {
    const text = (await file.text()).slice(0, 4_000_000);
    return { text };
  }
}

const CLIENT_STRATEGIES: IClientFormatExtractorStrategy[] = [
  new PdfStrategy(),
  new GzipTextStrategy(),
  new XlsxStrategy(),
  new ZipStrategy(),
  new PlainUtf8Strategy(),
];

export async function readMultiFormatSourceFile(
  file: File,
  onProgress?: (page: number, total: number) => void,
): Promise<{ text: string; pdf?: PdfExtractionResult; formatNote?: string }> {
  const strat = CLIENT_STRATEGIES.find((s) => s.canHandle(file)) || CLIENT_STRATEGIES[CLIENT_STRATEGIES.length - 1];
  return strat.extractText(file, onProgress);
}

/**
 * Analiza localmente las fuentes cargadas y detecta si constituye una ingesta masiva
 * o estructurada que se beneficia de `curationMode = "smart_massive"`.
 */
export function analyzeMassiveIngestionClient(sources: ClientSourceSummary[]): MassiveIngestionAnalysis {
  let totalChars = 0;
  const seenSignatures = new Set<string>();
  const duplicateFiles: string[] = [];
  const structuredFormats = new Set<string>();

  for (const s of sources) {
    const content = s.content || "";
    totalChars += content.length;
    const fname = s.fileName || s.name || "";
    const ext = fname.toLowerCase().split(".").pop() || "";
    if (["json", "xml", "csv", "gz", "xlsx", "zip"].includes(ext)) {
      structuredFormats.add(ext.toUpperCase());
    }
    if (fname && content.length > 0) {
      const sig = `${content.length}:${content.slice(0, 200)}:${content.slice(-200)}`;
      if (seenSignatures.has(sig) || /\.\d+$/.test(fname)) {
        duplicateFiles.push(fname);
      } else {
        seenSignatures.add(sig);
      }
    }
  }

  const reasons: string[] = [];
  if (totalChars >= 1_200_000) {
    reasons.push(`Gran volumen textual (${(totalChars / 1_000_000).toFixed(2)}M caracteres)`);
  }
  if (sources.filter((s) => Boolean(s.content)).length >= 3) {
    reasons.push(`${sources.length} fuentes simultáneas detectadas`);
  }
  if (duplicateFiles.length > 0) {
    reasons.push(`Archivos duplicados detectados (${duplicateFiles.join(", ")})`);
  }
  if (structuredFormats.size > 0) {
    reasons.push(`Formatos estructurados (${Array.from(structuredFormats).join(", ")}) aptos para extracción determinística`);
  }

  const estimatedStandardChunks = Math.max(1, Math.ceil(totalChars / 850));
  const estimatedCuratedChunks = Math.max(
    1,
    Math.ceil((totalChars * (duplicateFiles.length > 0 ? 0.65 : 0.85)) / 2400),
  );
  const reductionPercent =
    totalChars > 0 ? Math.max(0, Math.round((1 - estimatedCuratedChunks / estimatedStandardChunks) * 100)) : 0;

  return {
    isMassive:
      totalChars >= 1_200_000 ||
      sources.filter((s) => Boolean(s.content)).length >= 3 ||
      duplicateFiles.length > 0 ||
      structuredFormats.size > 0,
    reasons,
    totalChars,
    estimatedStandardChunks,
    estimatedCuratedChunks,
    reductionPercent,
    duplicateFiles,
    structuredFormats: Array.from(structuredFormats),
  };
}
