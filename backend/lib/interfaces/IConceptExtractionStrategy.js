'use strict';

/**
 * @file IConceptExtractionStrategy.js
 * @description Contrato Strategy para la extracción semántica de `:Concepto` y relaciones
 *   entre conceptos (determinística desde esquemas/patrones normativos, por LLM o híbrida).
 */

class IConceptExtractionStrategy {
  getName() {
    throw new Error('IConceptExtractionStrategy.getName() debe ser implementado por la subclase');
  }

  /**
   * Enriquecer una unidad/chunk con entidades `:Concepto` y aristas semánticas.
   *
   * @param {{ chunkId: string, content: string, concepts?: Array, relations?: Array }} _unit
   * @param {{ index?: number, ragId?: string, ingestionConfig?: object, preferDeterministic?: boolean }} [_context]
   * @returns {Promise<{ concepts: Array<{ name: string, type: string, mid: string }>, relations: Array<{ sourceMid: string, targetMid: string, type: string }> }>}
   */
  async extractConcepts(_unit, _context = {}) {
    throw new Error('IConceptExtractionStrategy.extractConcepts() debe ser implementado por la subclase');
  }
}

module.exports = { IConceptExtractionStrategy };
