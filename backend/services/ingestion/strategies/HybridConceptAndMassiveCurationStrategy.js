'use strict';

/**
 * @file HybridConceptAndMassiveCurationStrategy.js
 * @description Implementaciones concretas de:
 *   - `DeterministicRegexConceptStrategy` + `LlmSemanticConceptStrategy` + `HybridConceptExtractionStrategy` (`IConceptExtractionStrategy`)
 *   - `SmartMassiveCurationStrategy` (`IMassiveCurationStrategy`)
 *   - `MultiFormatStrategyRegistry` (registro polimórfico que selecciona la estrategia de formato adecuada)
 */

const crypto = require('node:crypto');
const { IConceptExtractionStrategy } = require('../../../lib/interfaces/IConceptExtractionStrategy');
const { IMassiveCurationStrategy } = require('../../../lib/interfaces/IMassiveCurationStrategy');
const { StructuredJsonFormatStrategy, slugMid } = require('./StructuredJsonFormatStrategy');
const { StructuredXmlFormatStrategy } = require('./StructuredXmlFormatStrategy');
const {
  PdfProseFormatStrategy,
  TabularCsvXlsxFormatStrategy,
  ZipArchiveFormatStrategy,
} = require('./TabularAndArchiveFormatStrategy');
const { extractWithARoG } = require('../Extractor');

const MASSIVE_BYTES_THRESHOLD = 1.5 * 1024 * 1024; // 1.5 MB de texto/fuentes dispara aviso de ingesta masiva
const MASSIVE_FILES_THRESHOLD = 4;

/**
 * Patrones determinísticos de dominio (técnicos, jurídicos, normativos y doctrinales)
 * para extraer `:Concepto` a costo $0 y latencia sub-milisegundo cuando el texto los cita.
 */
const DETERMINISTIC_PATTERNS = [
  { regex: /\bCVE-\d{4}-\d{4,7}\b/gi, type: 'Vulnerabilidad_CVE', prefix: 'cve' },
  { regex: /\bCWE-\d{1,5}\b/gi, type: 'Debilidad_CWE', prefix: 'cwe' },
  { regex: /\bT\d{4}(?:\.\d{3})?\b/g, type: 'Tecnica_MITRE', prefix: 'mitre' },
  { regex: /\bNIST\s+SP\s+800-\d+[A-Z]?(?:r\d+)?\b/gi, type: 'Estandar_NIST', prefix: 'nist_doc' },
  { regex: /\b(?:AC|AU|AT|CM|CP|IA|IR|MA|MP|PE|PL|PM|PS|PT|RA|CA|SC|SI|SR)-\d{1,2}\b/g, type: 'Control_NIST_800_53', prefix: 'nist_ctrl' },
  { regex: /\b\d{1,2}\s+U\.S\.C\.\s*§*\s*\d+[a-z0-9-]*\b/gi, type: 'Estatuto_USC', prefix: 'usc' },
  { regex: /\b(?:GDPR|RGPD|CCPA|CPRA|LGPD|EDPB|HIPAA|CFAA|DMCA)\b/g, type: 'Marco_Regulatorio', prefix: 'reg' },
  { regex: /\bArt(?:ículo|icle|\.)\s+\d{1,3}(?:\(\d+\))?\b/gi, type: 'Articulo_Normativo', prefix: 'art' },
  { regex: /\b(?:FM|ATP|MCWP|JP|AR)\s+\d{1,3}-\d{1,3}(?:\.\d+)?\b/g, type: 'Doctrina_Militar', prefix: 'doc_mil' },
  { regex: /\b(?:OSINT|HUMINT|SIGINT|IMINT|MASINT|GEOINT|OPSEC|MDMP|IPB|ACH)\b/g, type: 'Disciplina_Inteligencia', prefix: 'intel' },
];

class DeterministicPatternConceptStrategy extends IConceptExtractionStrategy {
  getName() {
    return 'deterministic_pattern';
  }

  async extractConcepts(unit) {
    const existingConcepts = Array.isArray(unit.concepts) ? [...unit.concepts] : [];
    const existingRelations = Array.isArray(unit.relations) ? [...unit.relations] : [];
    const seenMids = new Set(existingConcepts.map((c) => c.mid));
    const text = String(unit.content || '');

    for (const pat of DETERMINISTIC_PATTERNS) {
      const matches = text.match(pat.regex);
      if (!matches) continue;
      for (const rawMatch of matches.slice(0, 6)) {
        const clean = rawMatch.replace(/\s+/g, ' ').trim();
        const mid = slugMid(pat.prefix, clean);
        if (seenMids.has(mid)) continue;
        seenMids.add(mid);
        existingConcepts.push({ name: clean, type: pat.type, mid });
        if (seenMids.size >= 10) break;
      }
      if (seenMids.size >= 10) break;
    }

    // Construir relación co-ocurrente hacia el concepto ancla del chunk si hay >= 2 conceptos y 0 relaciones previas
    if (existingRelations.length === 0 && existingConcepts.length >= 2) {
      const anchor = existingConcepts[0];
      for (let i = 1; i < Math.min(existingConcepts.length, 5); i++) {
        existingRelations.push({
          sourceMid: anchor.mid,
          targetMid: existingConcepts[i].mid,
          type: 'VINCULADO_CON',
        });
      }
    }

    return { concepts: existingConcepts, relations: existingRelations };
  }
}

class LlmSemanticConceptStrategy extends IConceptExtractionStrategy {
  constructor(deps = {}) {
    super();
    this.extractFn = deps.extractWithARoG || extractWithARoG;
  }

  getName() {
    return 'llm_arog';
  }

  async extractConcepts(unit, context = {}) {
    const extraction = await this.extractFn(unit.content, context.index || 0, context.ingestionConfig || {});
    const concepts = Array.isArray(extraction?.entities)
      ? extraction.entities.map((e, idx) => ({
          name: String(e.name || e.mid || 'Concepto'),
          type: String(e.type || 'Concepto'),
          mid: String(e.mid || slugMid('llm', e.name || idx)),
        }))
      : [];
    const relations = Array.isArray(extraction?.relations) ? extraction.relations : [];
    return { concepts, relations };
  }
}

/**
 * Estrategia Híbrida (`HybridConceptExtractionStrategy`):
 *   1. Ejecuta siempre la extracción determinística de esquema + patrones normativos.
 *   2. Si la unidad proviene de prosa no estructurada (PDF/MD) y tiene pocos conceptos (< 2)
 *      y hay presupuesto de llamadas LLM disponible (`llmBudgetRemaining > 0`), invoca el LLM (`DeepSeek` / ARoG).
 */
class HybridConceptExtractionStrategy extends IConceptExtractionStrategy {
  constructor(deps = {}) {
    super();
    this.deterministic = deps.deterministic || new DeterministicPatternConceptStrategy();
    this.llm = deps.llm || new LlmSemanticConceptStrategy(deps);
  }

  getName() {
    return 'hybrid_deterministic_llm';
  }

  async extractConcepts(unit, context = {}) {
    const det = await this.deterministic.extractConcepts(unit, context);
    const allowLlm =
      context.enableLlm !== false &&
      Boolean(context.ingestionConfig?.apiKey) &&
      (context.llmBudgetRemaining === undefined || context.llmBudgetRemaining > 0);

    if (det.concepts.length >= 2 || !allowLlm) {
      return det;
    }

    try {
      const llmRes = await this.llm.extractConcepts(unit, context);
      const mergedMap = new Map();
      for (const c of [...det.concepts, ...llmRes.concepts]) {
        if (c && c.mid && !mergedMap.has(c.mid)) mergedMap.set(c.mid, c);
      }
      return {
        concepts: Array.from(mergedMap.values()).slice(0, 12),
        relations: [...det.relations, ...llmRes.relations].slice(0, 12),
      };
    } catch (_) {
      return det;
    }
  }
}

/**
 * Estrategia de Curación de Ingesta Masiva (`SmartMassiveCurationStrategy`).
 */
class SmartMassiveCurationStrategy extends IMassiveCurationStrategy {
  getName() {
    return 'smart_massive_curation';
  }

  buildPolicy(overrides = {}) {
    const mode = String(overrides.mode || 'standard').toLowerCase();
    if (mode === 'smart_massive' || mode === 'curated' || overrides.smartCuration === true) {
      return {
        mode: 'smart_massive',
        deduplicateFiles: overrides.deduplicateFiles !== false,
        deduplicateChunks: true,
        chunkSize: Number(overrides.chunkSize) || 2600,
        chunkOverlap: Number(overrides.chunkOverlap) || 200,
        minTabularScore: overrides.minTabularScore !== undefined ? Number(overrides.minTabularScore) : 0.2,
        maxUnitsPerFile: Number(overrides.maxUnitsPerFile) || 1800,
        maxTotalUnits: Number(overrides.maxTotalUnits) || 15000,
        hybridConcepts: true,
        maxLlmConceptCallsPerSource: Number(overrides.maxLlmConceptCallsPerSource) || 25,
      };
    }

    return {
      mode: 'standard',
      deduplicateFiles: false,
      deduplicateChunks: true,
      chunkSize: Number(overrides.chunkSize) || 1000,
      chunkOverlap: Number(overrides.chunkOverlap) || 200,
      minTabularScore: 0,
      maxUnitsPerFile: Number(overrides.maxUnitsPerFile) || 5000,
      maxTotalUnits: Number(overrides.maxTotalUnits) || 25000,
      hybridConcepts: Boolean(overrides.hybridConcepts),
      maxLlmConceptCallsPerSource: Number(overrides.maxLlmConceptCallsPerSource) || 200,
    };
  }

  analyzeSources(sources = []) {
    const list = Array.isArray(sources) ? sources : [];
    let totalBytes = 0;
    const seenHashes = new Map();
    const duplicateFiles = [];
    const structuredFormats = new Set();

    for (const src of list) {
      const fname = String(src.fileName || src.name || 'unnamed');
      const contentStr = typeof src.content === 'string' ? src.content : '';
      const bytes = Number(src.sizeBytes) || Buffer.byteLength(contentStr, 'utf8');
      totalBytes += bytes;

      const ext = fname.toLowerCase().split('.').pop();
      if (['json', 'xml', 'csv', 'gz', 'xlsx', 'zip'].includes(ext)) {
        structuredFormats.add(ext);
      }

      // Detectar archivos duplicados (por hash de contenido o sufijo .1 de descarga repetida)
      const sig = contentStr
        ? crypto.createHash('sha256').update(contentStr).digest('hex')
        : `${fname.replace(/\.\d+$/, '')}:${bytes}`;

      if (seenHashes.has(sig) || /\.\d+$/.test(fname)) {
        duplicateFiles.push(fname);
      } else {
        seenHashes.set(sig, fname);
      }
    }

    const estimatedStandardChunks = Math.ceil(totalBytes / 850);
    const estimatedCuratedChunks = Math.ceil((totalBytes * (duplicateFiles.length > 0 ? 0.65 : 0.85)) / 2400);

    const reasons = [];
    if (totalBytes >= MASSIVE_BYTES_THRESHOLD) {
      reasons.push(`Volumen elevado detectado (${(totalBytes / (1024 * 1024)).toFixed(2)} MB)`);
    }
    if (list.length >= MASSIVE_FILES_THRESHOLD) {
      reasons.push(`Múltiples fuentes simultáneas (${list.length} archivos)`);
    }
    if (duplicateFiles.length > 0) {
      reasons.push(`Archivos redundantes/duplicados detectados (${duplicateFiles.join(', ')})`);
    }
    if (structuredFormats.size > 0) {
      reasons.push(`Formatos estructurados aptos para extracción determinística (${Array.from(structuredFormats).join(', ')})`);
    }

    const isMassive =
      totalBytes >= MASSIVE_BYTES_THRESHOLD ||
      list.length >= MASSIVE_FILES_THRESHOLD ||
      duplicateFiles.length > 0 ||
      structuredFormats.size > 0;

    return {
      isMassive,
      reasons,
      totalBytes,
      fileCount: list.length,
      duplicateFiles,
      structuredFormats: Array.from(structuredFormats),
      estimatedStandardChunks,
      estimatedCuratedChunks,
      estimatedNodeReductionPercent:
        estimatedStandardChunks > 0
          ? Math.max(0, Math.round((1 - estimatedCuratedChunks / estimatedStandardChunks) * 100))
          : 0,
      recommendedPolicy: this.buildPolicy({ mode: isMassive ? 'smart_massive' : 'standard' }),
    };
  }

  curateUnits(units = [], policy = {}) {
    const seenContentHashes = new Set();
    const curated = [];
    let droppedDuplicates = 0;
    let droppedByCap = 0;
    const maxTotal = policy.maxTotalUnits || 15000;

    for (const u of units) {
      const normalized = String(u?.content || '').trim();
      if (normalized.length < 20) continue;

      const hash = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
      if (seenContentHashes.has(hash)) {
        droppedDuplicates += 1;
        continue;
      }
      seenContentHashes.add(hash);

      if (curated.length >= maxTotal) {
        droppedByCap += 1;
        continue;
      }

      curated.push({
        ...u,
        content_hash: hash,
      });
    }

    return {
      units: curated,
      stats: {
        inputCount: units.length,
        retainedCount: curated.length,
        droppedDuplicates,
        droppedByCap,
      },
    };
  }
}

/**
 * Registro central polimórfico (`MultiFormatStrategyRegistry`) que programa contra `IDocumentFormatStrategy`.
 */
class MultiFormatStrategyRegistry {
  constructor(strategies = null) {
    this.strategies = strategies || [
      new ZipArchiveFormatStrategy(),
      new TabularCsvXlsxFormatStrategy(),
      new StructuredJsonFormatStrategy(),
      new StructuredXmlFormatStrategy(),
      new PdfProseFormatStrategy(), // Fallback universal al final
    ];
  }

  resolveStrategy(descriptor = {}) {
    for (const strat of this.strategies) {
      if (strat.canHandle(descriptor)) return strat;
    }
    return this.strategies[this.strategies.length - 1];
  }

  async extractFromSource(input = {}) {
    const contentSample = typeof input.content === 'string' ? input.content.slice(0, 512) : '';
    const strategy = this.resolveStrategy({
      fileName: input.fileName,
      mimeType: input.mimeType,
      contentSample,
      isBinary: Buffer.isBuffer(input.binaryBuffer),
    });

    return strategy.extractUnits({
      ...input,
      registry: this,
    });
  }
}

const multiFormatStrategyRegistry = new MultiFormatStrategyRegistry();
const smartMassiveCurationStrategy = new SmartMassiveCurationStrategy();
const hybridConceptExtractionStrategy = new HybridConceptExtractionStrategy();

module.exports = {
  DeterministicPatternConceptStrategy,
  LlmSemanticConceptStrategy,
  HybridConceptExtractionStrategy,
  SmartMassiveCurationStrategy,
  MultiFormatStrategyRegistry,
  multiFormatStrategyRegistry,
  smartMassiveCurationStrategy,
  hybridConceptExtractionStrategy,
};
