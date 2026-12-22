'use strict';

/**
 * @file IDocumentFormatStrategy.js
 * @description Contrato Strategy ("Programar hacia una interfaz, no hacia una implementación")
 *   para parsear y normalizar documentos heterogéneos (.pdf, .md, .txt, .json STIX/OSCAL/KEV/ASVS,
 *   .xml USLM/CWE, .csv/.csv.gz, .xlsx, .zip) en unidades semánticas listas para el grafo RAG.
 */

class IDocumentFormatStrategy {
  /**
   * Identificador único de la estrategia (ej. 'structured_json', 'uslm_xml', 'tabular_csv_xlsx').
   * @returns {string}
   */
  getName() {
    throw new Error('IDocumentFormatStrategy.getName() debe ser implementado por la subclase');
  }

  /**
   * Determina si esta estrategia soporta el archivo o contenido suministrado.
   *
   * @param {{ fileName?: string, mimeType?: string, contentSample?: string, isBinary?: boolean }} _descriptor
   * @returns {boolean}
   */
  canHandle(_descriptor) {
    throw new Error('IDocumentFormatStrategy.canHandle() debe ser implementado por la subclase');
  }

  /**
   * Extrae unidades semánticas estructuradas (`chunks` con `concepts` y `relations` opcionales).
   *
   * @param {{
   *   fileName?: string,
   *   sourceId?: string,
   *   content?: string,
   *   binaryBuffer?: Buffer,
   *   curationPolicy?: object,
   *   registry?: object
   * }} _input
   * @returns {Promise<{
   *   units: Array<{
   *     chunkId: string,
   *     content: string,
   *     concepts?: Array<{ name: string, type: string, mid: string }>,
   *     relations?: Array<{ sourceMid: string, targetMid: string, type: string }>,
   *     relevanceScore?: number
   *   }>,
   *   metadata?: object
   * }>}
   */
  async extractUnits(_input) {
    throw new Error('IDocumentFormatStrategy.extractUnits() debe ser implementado por la subclase');
  }
}

module.exports = { IDocumentFormatStrategy };
