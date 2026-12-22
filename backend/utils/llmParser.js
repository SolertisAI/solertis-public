'use strict';

/**
 * Procesa y parsea una respuesta JSON del LLM de forma tolerante a fallas.
 * Soporta limpieza de bloques markdown (```json ... ```) y reintentos.
 *
 * @param {string} text
 * @returns {object|null}
 */
const parseJsonResponse = (text) => {
    if (!text) return null;
    try {
        let jsonStr = text.trim();
        if (jsonStr.startsWith('```')) {
            const lines = jsonStr.split('\n');
            const contentLines = lines.slice(1).filter(l => !l.trim().match(/^```/));
            jsonStr = contentLines.join('\n');
        }
        return JSON.parse(jsonStr);
    } catch (_) {
        return null;
    }
};

/**
 * Extrae un puntaje numérico (0.0 a 1.0) de la respuesta del evaluador.
 * Soporta formato estructurado JSON y diversos fallbacks por expresiones regulares.
 *
 * @param {string} text
 * @returns {number} Score parseado (o 0.5 si no es posible extraerlo)
 */
const extractScore = (text) => {
    if (!text) return 0.5;
    
    // 1. Intentar parsear como JSON estructurado
    const parsed = parseJsonResponse(text);
    if (parsed && typeof parsed === 'object' && parsed.score !== undefined) {
        const val = parseFloat(parsed.score);
        if (!isNaN(val) && val >= 0 && val <= 1) {
            return val;
        }
    }

    // Fallback 1: Buscar propiedad score en texto plano mediante regex
    const matchScore = text.trim().match(/["']?score["']?\s*:\s*(\d+\.?\d*)/i);
    if (matchScore) {
        const parts = matchScore[0].split(':');
        const val = parseFloat(parts[1]);
        if (!isNaN(val) && val >= 0 && val <= 1) return val;
    }

    // Fallback 2: Buscar cualquier número decimal en el texto
    const fallbackDecimal = text.trim().match(/(\d+\.\d+)/);
    if (fallbackDecimal) {
        const val = parseFloat(fallbackDecimal[1]);
        if (!isNaN(val) && val >= 0 && val <= 1) return val;
    }

    // Fallback 3: Extraer primer número entero/decimal del inicio del texto
    const matchStart = text.trim().match(/^(\d+\.?\d*)/);
    if (matchStart) {
        const val = parseFloat(matchStart[1]);
        if (!isNaN(val) && val >= 0 && val <= 1) return val;
    }

    return 0.5; // neutral fallback
};

module.exports = {
    parseJsonResponse,
    extractScore
};
