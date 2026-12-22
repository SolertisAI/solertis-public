'use strict';

/**
 * @file TabularAndArchiveFormatStrategy.js
 * @description Implementaciones concretas de `IDocumentFormatStrategy` para:
 *   1. `PdfProseFormatStrategy`: PDF extraído / Markdown / TXT con chunking semántico adaptativo.
 *   2. `TabularCsvXlsxFormatStrategy`: `.csv`, `.tsv`, `.csv.gz` y `.xlsx` (OOXML nativo en Node `zlib`,
 *      0 dependencias externas vulnerables), con filtrado inteligente de relevancia (ej. EPSS >= umbral).
 *   3. `ZipArchiveFormatStrategy`: descompresión segura en memoria de archivos `.zip` delegando cada
 *      entrada interna al `MultiFormatStrategyRegistry`.
 */

const zlib = require('node:zlib');
const { IDocumentFormatStrategy } = require('../../../lib/interfaces/IDocumentFormatStrategy');
const { chunkText, DEFAULT_CHUNK_SIZE, DEFAULT_CHUNK_OVERLAP } = require('../Chunker');
const { stripXmlTags } = require('./StructuredXmlFormatStrategy');
const { slugMid } = require('./StructuredJsonFormatStrategy');

/**
 * Desempaquetador ZIP minimalista en puro Node.js (soporta métodos Store=0 y Deflate=8)
 * con límite anti-ZipBomb (`maxTotalUncompressedBytes = 80 MB`).
 */
function extractZipEntries(buffer, maxTotalUncompressedBytes = 80 * 1024 * 1024) {
  const entries = [];
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return entries;

  // Localizar End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  const minSearch = Math.max(0, buffer.length - 65558);
  for (let i = buffer.length - 22; i >= minSearch; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return entries;

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  let ptr = cdOffset;
  let accumulatedBytes = 0;

  for (let idx = 0; idx < totalEntries && ptr + 46 <= buffer.length; idx++) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) break;
    const compressionMethod = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const uncompressedSize = buffer.readUInt32LE(ptr + 24);
    const fileNameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);

    const entryName = buffer.slice(ptr + 46, ptr + 46 + fileNameLen).toString('utf8');
    ptr += 46 + fileNameLen + extraLen + commentLen;

    if (entryName.endsWith('/') || uncompressedSize === 0) continue;
    if (accumulatedBytes + uncompressedSize > maxTotalUncompressedBytes) break;
    if (localHeaderOffset + 30 > buffer.length) continue;

    const lNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) continue;

    const slice = buffer.slice(dataStart, dataEnd);
    let dataBuf = null;
    if (compressionMethod === 0) {
      dataBuf = slice;
    } else if (compressionMethod === 8) {
      try {
        dataBuf = zlib.inflateRawSync(slice, { maxOutputLength: maxTotalUncompressedBytes - accumulatedBytes });
      } catch (_) {
        continue;
      }
    }

    if (dataBuf) {
      accumulatedBytes += dataBuf.length;
      entries.push({ name: entryName, buffer: dataBuf });
    }
  }

  return entries;
}

/**
 * Extrae texto tabular de un archivo OOXML `.xlsx` usando `extractZipEntries` sobre `xl/sharedStrings.xml` y `xl/worksheets/sheet*.xml`.
 */
function parseXlsxBufferToLines(buffer) {
  const entries = extractZipEntries(buffer);
  const sharedStringsEntry = entries.find((e) => e.name === 'xl/sharedStrings.xml');
  const sharedStrings = [];

  if (sharedStringsEntry) {
    const ssXml = sharedStringsEntry.buffer.toString('utf8');
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRegex.exec(ssXml)) !== null) {
      sharedStrings.push(stripXmlTags(m[1]));
    }
  }

  const lines = [];
  const sheetEntries = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name));
  for (const sheet of sheetEntries) {
    const xml = sheet.buffer.toString('utf8');
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRegex.exec(xml)) !== null) {
      const rowXml = rm[1];
      const cells = [];
      const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm;
      while ((cm = cellRegex.exec(rowXml)) !== null) {
        const attrs = cm[1];
        const inner = cm[2];
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const valMatch = inner.match(/<v>([\s\S]*?)<\/v>/) || inner.match(/<is>([\s\S]*?)<\/is>/);
        if (!valMatch) continue;
        const rawVal = stripXmlTags(valMatch[1]);
        if (typeMatch && typeMatch[1] === 's') {
          const idx = Number(rawVal);
          cells.push(sharedStrings[idx] !== undefined ? sharedStrings[idx] : rawVal);
        } else {
          cells.push(rawVal);
        }
      }
      const joined = cells.map((c) => String(c || '').trim()).filter(Boolean).join(' | ');
      if (joined.length > 3) lines.push(joined);
    }
  }
  return lines;
}

class PdfProseFormatStrategy extends IDocumentFormatStrategy {
  getName() {
    return 'pdf_markdown_prose';
  }

  canHandle() {
    // Estrategia por defecto para texto extraído de PDF, Markdown o TXT
    return true;
  }

  async extractUnits({ fileName = 'document.txt', sourceId = 'doc_src', content = '', binaryBuffer = null, curationPolicy = {} }) {
    let text = content || '';
    if (!text && binaryBuffer) {
      text = binaryBuffer.toString('utf8');
    }

    const chunkSize = curationPolicy.chunkSize || DEFAULT_CHUNK_SIZE;
    const chunkOverlap = curationPolicy.chunkOverlap || DEFAULT_CHUNK_OVERLAP;
    const maxUnits = curationPolicy.maxUnitsPerFile || 2500;

    const slices = chunkText(text, chunkSize, chunkOverlap).slice(0, maxUnits);
    return {
      units: slices.map((s, idx) => ({
        chunkId: `${sourceId}_chunk_${idx}`,
        content: `[${fileName}]\n${s}`,
        concepts: [],
        relations: [],
      })),
      metadata: { format: 'prose', extractedCount: slices.length },
    };
  }
}

class TabularCsvXlsxFormatStrategy extends IDocumentFormatStrategy {
  getName() {
    return 'tabular_csv_xlsx';
  }

  canHandle({ fileName = '', mimeType = '' } = {}) {
    const lower = String(fileName).toLowerCase();
    return (
      lower.endsWith('.csv') ||
      lower.endsWith('.tsv') ||
      lower.endsWith('.csv.gz') ||
      lower.endsWith('.xlsx') ||
      mimeType.includes('csv') ||
      mimeType.includes('spreadsheetml')
    );
  }

  async extractUnits({ fileName = 'table.csv', sourceId = 'tab_src', content = '', binaryBuffer = null, curationPolicy = {} }) {
    const lower = String(fileName).toLowerCase();
    const minScore = curationPolicy.minTabularScore ?? 0.2;
    const rowsPerChunk = curationPolicy.rowsPerChunk || 15;
    const maxUnits = curationPolicy.maxUnitsPerFile || 800;

    if (lower.endsWith('.xlsx') && binaryBuffer) {
      const lines = parseXlsxBufferToLines(binaryBuffer);
      const units = [];
      for (let i = 0; i < lines.length && units.length < maxUnits; i += rowsPerChunk) {
        const block = lines.slice(i, i + rowsPerChunk).join('\n');
        units.push({
          chunkId: `${sourceId}_xlsx_${units.length}`,
          content: `[Tabla ${fileName}]\n${block}`.slice(0, 2800),
          concepts: [{ name: fileName.replace(/\.xlsx$/i, ''), type: 'Matriz_Referencia', mid: slugMid('xlsx', fileName) }],
          relations: [],
        });
      }
      return { units, metadata: { format: 'xlsx', totalRows: lines.length, extractedCount: units.length } };
    }

    let rawText = content || '';
    if (!rawText && binaryBuffer) {
      if (lower.endsWith('.gz')) {
        rawText = zlib.gunzipSync(binaryBuffer).toString('utf8');
      } else {
        rawText = binaryBuffer.toString('utf8');
      }
    }

    const rawLines = rawText.split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
    if (rawLines.length === 0) return { units: [], metadata: { format: 'csv', extractedCount: 0 } };

    const header = rawLines[0];
    const headers = header.split(',');
    const isEpss = header.toLowerCase().includes('cve') && header.toLowerCase().includes('epss');

    const selectedRows = [];
    for (let i = 1; i < rawLines.length; i++) {
      const cols = rawLines[i].split(',');
      if (isEpss) {
        const epssProb = parseFloat(cols[1]);
        if (Number.isNaN(epssProb) || epssProb < minScore) continue;
        selectedRows.push({
          cve: cols[0],
          score: epssProb,
          line: `${cols[0]}: probabilidad EPSS=${(epssProb * 100).toFixed(1)}% (percentil ${(parseFloat(cols[2] || '0') * 100).toFixed(1)}%)`,
        });
      } else {
        selectedRows.push({
          cve: null,
          score: 1,
          line: cols.map((v, idx) => `${headers[idx] || `col_${idx}`}=${v}`).join(', '),
        });
      }
    }

    if (isEpss) {
      selectedRows.sort((a, b) => b.score - a.score);
    }

    const units = [];
    const batchRows = isEpss ? 25 : rowsPerChunk;
    for (let i = 0; i < selectedRows.length && units.length < maxUnits; i += batchRows) {
      const group = selectedRows.slice(i, i + batchRows);
      const concepts = [];
      for (const r of group.slice(0, 8)) {
        if (r.cve) {
          concepts.push({ name: r.cve, type: 'Vulnerabilidad_CVE', mid: slugMid('cve', r.cve) });
        }
      }
      units.push({
        chunkId: `${sourceId}_csv_${units.length}`,
        content: `[${fileName} — Registros Priorizados]\n` + group.map((g) => `• ${g.line}`).join('\n'),
        concepts,
        relations: [],
        relevanceScore: group[0]?.score ?? 0.8,
      });
    }

    return {
      units,
      metadata: {
        format: isEpss ? 'epss_csv_curated' : 'csv',
        totalRows: rawLines.length - 1,
        retainedRows: selectedRows.length,
        extractedCount: units.length,
      },
    };
  }
}

class ZipArchiveFormatStrategy extends IDocumentFormatStrategy {
  getName() {
    return 'zip_archive';
  }

  canHandle({ fileName = '', mimeType = '' } = {}) {
    const lower = String(fileName).toLowerCase();
    return lower.endsWith('.zip') || mimeType.includes('application/zip');
  }

  async extractUnits({ fileName = 'archive.zip', sourceId = 'zip_src', binaryBuffer = null, curationPolicy = {}, registry = null }) {
    if (!binaryBuffer || !registry) {
      return { units: [], metadata: { format: 'zip', extractedCount: 0 } };
    }

    const innerEntries = extractZipEntries(binaryBuffer);
    const allUnits = [];
    const maxUnits = curationPolicy.maxUnitsPerFile || 1600;

    for (const entry of innerEntries) {
      if (allUnits.length >= maxUnits) break;
      const baseName = entry.name.split('/').pop() || entry.name;
      if (baseName.startsWith('.')) continue;

      const subResult = await registry.extractFromSource({
        fileName: baseName,
        sourceId: `${sourceId}_${slugMid('f', baseName)}`,
        binaryBuffer: entry.buffer,
        curationPolicy: { ...curationPolicy, maxUnitsPerFile: maxUnits - allUnits.length },
      });
      allUnits.push(...(subResult.units || []));
    }

    return {
      units: allUnits.slice(0, maxUnits),
      metadata: { format: 'zip_archive', archive: fileName, filesProcessed: innerEntries.length, extractedCount: allUnits.length },
    };
  }
}

module.exports = {
  PdfProseFormatStrategy,
  TabularCsvXlsxFormatStrategy,
  ZipArchiveFormatStrategy,
  extractZipEntries,
  parseXlsxBufferToLines,
};
