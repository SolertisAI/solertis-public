'use strict';

/**
 * @file IMassiveCurationStrategy.js
 * @description Contrato Strategy para detectar peticiones de ingesta masiva por parte de
 *   cualquier usuario y aplicar curación inteligente (deduplicación de archivos/chunks,
 *   ventanas adaptativas, filtrado por score en tablas masivas y presupuesto de nodos).
 */

class IMassiveCurationStrategy {
  getName() {
    throw new Error('IMassiveCurationStrategy.getName() debe ser implementado por la subclase');
  }

  /**
   * Analiza un lote de fuentes propuestas antes de ingestar y recomienda parámetros de curación.
   *
   * @param {Array<{ fileName?: string, name?: string, sizeBytes?: number, content?: string }>} _sources
   * @returns {object}
   */
  analyzeSources(_sources) {
    throw new Error('IMassiveCurationStrategy.analyzeSources() debe ser implementado por la subclase');
  }

  /**
   * Construye la política efectiva de curación (`standard` vs `smart_massive`).
   *
   * @param {object} [_overrides]
   * @returns {object}
   */
  buildPolicy(_overrides = {}) {
    throw new Error('IMassiveCurationStrategy.buildPolicy() debe ser implementado por la subclase');
  }

  /**
   * Filtra y deduplica unidades extraídas según la política activa.
   *
   * @param {Array<object>} _units
   * @param {object} _policy
   * @returns {{ units: Array<object>, stats: object }}
   */
  curateUnits(_units, _policy) {
    throw new Error('IMassiveCurationStrategy.curateUnits() debe ser implementado por la subclase');
  }
}

module.exports = { IMassiveCurationStrategy };
