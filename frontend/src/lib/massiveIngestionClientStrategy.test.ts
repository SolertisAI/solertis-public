import { describe, expect, it } from "vitest";
import {
  analyzeMassiveIngestionClient,
  readMultiFormatSourceFile,
} from "./massiveIngestionClientStrategy";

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
});
