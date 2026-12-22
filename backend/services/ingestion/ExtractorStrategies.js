'use strict';

/**
 * @file ExtractorStrategies.js
 * @description Patrón Strategy (CU02) para la extracción y normalización de chunks
 *   por tipo de fuente:
 *   - `PdfMarkdownExtractorStrategy` (`static_file`)
 *   - `SqlExtractorStrategy` (`sql_db`)
 *   - `EdgeAiExtractorStrategy` (`edge_ai`)
 */

const fs = require('fs');
const path = require('path');
const { chunkText, DEFAULT_CHUNK_SIZE, DEFAULT_CHUNK_OVERLAP } = require('./Chunker');
const { ingestionInfrastructureFactory } = require('./IngestionInfrastructureFactory');
const {
  multiFormatStrategyRegistry,
  smartMassiveCurationStrategy,
} = require('./strategies/HybridConceptAndMassiveCurationStrategy');

/**
 * Interfaz base `ISourceExtractorStrategy`.
 */
class ISourceExtractorStrategy {
  // eslint-disable-next-line no-unused-vars
  async extract(context) {
    throw new Error('ISourceExtractorStrategy.extract() debe ser implementado por subclases');
  }
}

/**
 * Estrategia para archivos estáticos (PDF, Markdown, TXT o contenido directo).
 */
class PdfMarkdownExtractorStrategy extends ISourceExtractorStrategy {
  constructor(deps = {}) {
    super();
    this.documentParser = deps.documentParser || null;
    this.chunkFn = deps.chunkText || chunkText;
  }

  _getDocumentParser() {
    if (!this.documentParser) {
      this.documentParser = require('../../utils/documentParser');
    }
    return this.documentParser;
  }

  async extract(context) {
    const {
      content,
      binaryBuffer = null,
      fileName = '',
      sourceName = 'static_source',
      sourceDesc = '',
      sourceId = 'src',
      chunkSize = DEFAULT_CHUNK_SIZE,
      chunkOverlap = DEFAULT_CHUNK_OVERLAP,
      curationMode = 'standard',
      curationPolicy: customPolicy = null,
    } = context;

    const effectiveFileName = fileName || sourceName || 'static_source';
    const isStructuredOrCurated =
      curationMode === 'smart_massive' ||
      Boolean(customPolicy) ||
      Boolean(binaryBuffer) ||
      /\.(json|xml|csv|tsv|gz|xlsx|zip)$/i.test(effectiveFileName);

    // Delegación polimórfica hacia IDocumentFormatStrategy + IMassiveCurationStrategy
    if (isStructuredOrCurated && ((content && content.trim().length > 0) || binaryBuffer)) {
      const policy = customPolicy || smartMassiveCurationStrategy.buildPolicy({
        mode: curationMode,
        chunkSize: curationMode === 'smart_massive' ? undefined : chunkSize,
        chunkOverlap,
      });

      const extracted = await multiFormatStrategyRegistry.extractFromSource({
        fileName: effectiveFileName,
        sourceId,
        content: typeof content === 'string' ? content : '',
        binaryBuffer,
        curationPolicy: policy,
      });

      const { units } = smartMassiveCurationStrategy.curateUnits(extracted.units || [], policy);
      return units;
    }

    // SEC-01 Fix: Se prohíbe resolver rutas arbitrarias en disco desde `filePath` de usuario.
    // Solo se procesa `content` en memoria (extraído por el cliente vía pdfjs-dist / UTF-8).
    let rawText = '';
    if (content && typeof content === 'string' && content.trim().length > 0) {
      rawText = content;
    }

    if (!rawText) {
      rawText = `${sourceName}\n${sourceDesc}`.trim() || 'Contenido de fuente estática procesado exitosamente.';
    }

    const textChunks = this.chunkFn(rawText, chunkSize, chunkOverlap);
    return textChunks.map((text, idx) => ({
      chunkId: `${sourceId}_chunk_${idx}`,
      content: text,
      concepts: [],
      relations: [],
    }));
  }
}

/**
 * Estrategia para bases de datos relacionales externas (`sql_db`).
 */
class SqlExtractorStrategy extends ISourceExtractorStrategy {
  constructor(deps = {}) {
    super();
    this.infraFactory = deps.infraFactory || ingestionInfrastructureFactory;
  }

  _serializeRow(row, tableName) {
    const parts = [`Tabla: ${tableName}`];
    for (const [key, value] of Object.entries(row || {})) {
      parts.push(`${key}: ${value === null || value === undefined ? 'null' : String(value)}`);
    }
    return parts.join(' | ');
  }

  async extract(context) {
    const {
      dbType = 'postgresql',
      connectionString,
      tablesToIngest = [],
      rowLimit = 500,
      sourceId = 'sql_src',
    } = context;

    if (!connectionString) {
      const err = new Error('connectionString es obligatorio para SqlExtractorStrategy.');
      err.statusCode = 400;
      throw err;
    }

    const client = this.infraFactory.createRelationalClient(dbType, connectionString);
    const chunks = [];

    await client.connect();
    try {
      const availableTables = await client.getTables();
      const allowedSet = new Set(availableTables);
      const targets = tablesToIngest.filter((t) => allowedSet.has(t));

      for (const table of targets) {
        const rows = await client.queryRows(table, null, rowLimit);
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          chunks.push({
            chunkId: `${sourceId}_${table}_row_${i}`,
            content: this._serializeRow(row, table),
            table,
            row_data: row,
            concepts: [{ name: table.replace('public.', ''), type: 'Tabla', mid: `m.sql_${table}` }],
            relations: [],
          });
        }
      }
    } finally {
      await client.disconnect();
    }

    return chunks;
  }
}

/**
 * Estrategia para chunks pre-vectorizados por Edge AI en el cliente (`edge_ai`).
 */
class EdgeAiExtractorStrategy extends ISourceExtractorStrategy {
  async extract(context) {
    const chunks = context.chunks || context.payload?.chunks;
    const sourceId = context.dataSourceId || context.sourceId || `edge_src_${Date.now()}`;

    if (!Array.isArray(chunks) || chunks.length === 0) {
      const err = new Error('No se proporcionaron chunks para la ingesta Edge AI.');
      err.statusCode = 400;
      throw err;
    }

    return chunks.map((c, idx) => {
      const embedding = c.embedding || c.vector || [];
      if (!Array.isArray(embedding) || embedding.length === 0) {
        const err = new Error(
          `Vector de embedding inválido o vacío en el chunk "${c.chunkId || c.content || idx}".`
        );
        err.statusCode = 400;
        throw err;
      }

      return {
        chunkId: c.chunkId || `${sourceId}_chunk_${idx}`,
        content: String(c.content || c.text || ''),
        embedding,
        concepts: Array.isArray(c.concepts) ? c.concepts : [],
        relations: Array.isArray(c.relations) ? c.relations : [],
        metadata: c.metadata || {},
      };
    });
  }
}

const getExtractorStrategy = (sourceType, deps = {}) => {
  switch (sourceType) {
    case 'static_file':
      return new PdfMarkdownExtractorStrategy(deps);
    case 'sql_db':
      return new SqlExtractorStrategy(deps);
    case 'edge_ai':
      return new EdgeAiExtractorStrategy(deps);
    default: {
      const err = new Error(`Tipo de fuente no soportado: ${sourceType}`);
      err.statusCode = 400;
      throw err;
    }
  }
};

module.exports = {
  ISourceExtractorStrategy,
  PdfMarkdownExtractorStrategy,
  SqlExtractorStrategy,
  EdgeAiExtractorStrategy,
  getExtractorStrategy,
};
