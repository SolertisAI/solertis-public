import { describe, expect, it } from "vitest";
import { gzipSync, deflateRawSync } from "node:zlib";
import {
  analyzeMassiveIngestionClient,
  decompressBytes,
  extractZipEntriesInBrowser,
  readMultiFormatSourceFile,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
} from "./massiveIngestionClientStrategy";

function buildZip(entries: Array<{ name: string; data: Uint8Array; method?: 0 | 8; spoofedUncompSize?: number; localOffsetOverride?: number; compSizeOverride?: number }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const method = e.method ?? 8;
    const compData = method === 8 ? new Uint8Array(deflateRawSync(e.data)) : e.data;
    const compSize = e.compSizeOverride ?? compData.byteLength;
    const uncompSize = e.spoofedUncompSize ?? e.data.byteLength;

    const local = new Uint8Array(30 + nameBytes.byteLength + compData.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compSize, true);
    lv.setUint32(22, uncompSize, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(compData, 30 + nameBytes.byteLength);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, compSize, true);
    cv.setUint32(24, uncompSize, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, e.localOffsetOverride ?? offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.byteLength;
  }

  const centralSize = centralParts.reduce((acc, p) => acc + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const totalLen = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) { out.set(p, pos); pos += p.byteLength; }
  for (const p of centralParts) { out.set(p, pos); pos += p.byteLength; }
  out.set(eocd, pos);
  return out;
}

describe("massiveIngestionClientStrategy", () => {
  it("detecta archivos duplicados (.json.1) y formatos estructurados recomendando curación inteligente", () => {
    const bigJson = JSON.stringify({ type: "bundle", objects: Array.from({ length: 200 }, (_, i) => ({ id: i, text: "mitre-sample-technique-description" })) });
    const analysis = analyzeMassiveIngestionClient([
      { id: "1", fileName: "enterprise-attack.json", name: "MITRE", content: bigJson },
      { id: "2", fileName: "enterprise-attack.json.1", name: "MITRE dup", content: bigJson },
    ]);

    expect(analysis.isMassive).toBe(true);
    expect(analysis.duplicateFiles).toContain("enterprise-attack.json.1");
    expect(analysis.structuredFormats).toContain("JSON");
    expect(analysis.reductionPercent).toBeGreaterThan(0);
  });

  it("lee archivos de texto / JSON mediante la estrategia polimórfica cliente", async () => {
    const file = new File(['{"hello":"world"}'], "sample.json", { type: "application/json" });
    const res = await readMultiFormatSourceFile(file);
    expect(res.text).toBe('{"hello":"world"}');
  });

  it("aborta Gzip bomb individual > 15 MB leyendo chunks en streaming", async () => {
    const payload = new Uint8Array(MAX_TOTAL_UNCOMPRESSED_BYTES + 1024);
    const gz = new Uint8Array(gzipSync(payload));
    await expect(decompressBytes(gz, "gzip")).rejects.toThrow(/límite seguro/i);
  });

  it("aborta Zip bomb multi-entrada con uncompSize falsificado a 1 byte", async () => {
    const chunk = new Uint8Array(6 * 1024 * 1024); // 6 MB real x 3 = 18 MB > 15 MB
    const zip = buildZip([
      { name: "a.txt", data: chunk, spoofedUncompSize: 1 },
      { name: "b.txt", data: chunk, spoofedUncompSize: 1 },
      { name: "c.txt", data: chunk, spoofedUncompSize: 1 },
    ]);

    await expect(extractZipEntriesInBrowser(zip)).rejects.toThrow(/límite seguro/i);
  });

  it("aborta ZIP con más de MAX_ZIP_ENTRIES entradas y rechaza offsets/compSize fuera de rango", async () => {
    const tiny = new TextEncoder().encode("ok");
    const tooMany = Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => ({
      name: `f${i}.txt`,
      data: tiny,
      method: 0 as const,
    }));
    await expect(extractZipEntriesInBrowser(buildZip(tooMany))).rejects.toThrow(/entradas/i);

    const badOffset = buildZip([{ name: "bad.txt", data: tiny, method: 0, localOffsetOverride: 99999 }]);
    await expect(extractZipEntriesInBrowser(badOffset)).rejects.toThrow(/fuera de rango/i);

    const badComp = buildZip([{ name: "bad2.txt", data: tiny, method: 0, compSizeOverride: 99999 }]);
    await expect(extractZipEntriesInBrowser(badComp)).rejects.toThrow(/fuera de rango/i);
  });
});
