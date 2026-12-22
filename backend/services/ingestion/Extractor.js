'use strict';

/**
 * @file ingestion/Extractor.js
 * @description Extracción de entidades semánticas y relaciones (ARoG) usando LLMs.
 *
 * Soporta extracción avanzada (Gemini, DeepSeek, OpenAI) y extracción básica
 * local basada en expresiones regulares como fallback.
 */

const supabase = require('../../lib/supabase');
const LLMHelper = require('../LLMHelper');
const logger = require('../../lib/logger');

/**
 * Prompt del sistema para que el LLM extraiga entidades con ARoG (MIDs).
 */
const ARoG_SYSTEM_PROMPT = `Eres un extractor de conocimiento semántico y de negocio para un grafo RAG con privacidad ARoG.

Tu tarea:
1. IDENTIFICA las entidades y conceptos más importantes nombrados en el texto (personas, organizaciones, equipos, lugares, conceptos clave, reglas, tecnologías).
2. REEMPLAZA cada entidad por un MID (Machine ID) secuencial con prefijo "m.qb_" (ej. m.qb_001, m.qb_002).
3. CLASIFICA cada entidad por su tipo más preciso (Jugador, Equipo, Regla, Acción, Ubicación, Concepto, Premio, Tecnología).
4. IDENTIFICA relaciones semánticas claras entre entidades (PERTENECE_A, OTORGA, RESULTA_EN, UBICADO_EN, TRABAJA_EN, etc.).

REGLAS CRÍTICAS DE CONCISIÓN Y EVITACIÓN DE RUIDO:
- NUNCA extraigas valores numéricos genéricos, porcentajes, estadísticas aisladas, unidades de medida o números sueltos (por ejemplo, no extraigas "891", "92.05", "0.877 σ", "0.02%", "1500" o similares) como conceptos independientes a menos que formen parte crucial de un nombre propio o una regla específica.
- Extrae como MÁXIMO 15 entidades clave de negocio/dominio por chunk para evitar exceder el límite de tokens de respuesta y garantizar la concisión de los datos.

Responde ÚNICAMENTE con un objeto JSON (sin markdown) con esta estructura:
{
  "entities": [
    { "mid": "m.qb_001", "name": "Nombre Real", "type": "Tipo" }
  ],
  "relations": [
    { "sourceMid": "m.qb_001", "type": "PERTENECE_A", "targetMid": "m.qb_002" }
  ],
  "mapping": {
    "m.qb_001": "Nombre Real",
    "m.qb_002": "Otro Nombre Real"
  },
  "summary": "Breve resumen del chunk usando los MIDs en lugar de nombres reales."
}`;

/**
 * Resuelve la configuración del LLM de ingesta configurado para el RAG.
 *
 * @param {string} ragId
 * @returns {Promise<object>} Configuración de ingesta ({ provider: 'basic' | 'gemini' | 'deepseek' | ... })
 */
const resolveIngestionConfig = async (ragId) => {
    try {
        const { data: config } = await supabase
            .from('rag_configs')
            .select('advanced')
            .eq('rag_id', ragId)
            .single();

        const ingModel = config?.advanced?.ingestionModel;
        if (ingModel && ingModel.provider) {
            const provider = ingModel.provider.toLowerCase();
            
            if (provider === 'agnostic' || provider === 'basic' || ingModel.model === 'Agnostic') {
                return { provider: 'basic' };
            }

            let apiKey = ingModel.apiKey || '';
            if (!apiKey && ingModel.api_key_enc) {
                try {
                    const appCrypto = require('../../lib/crypto');
                    apiKey = appCrypto.decrypt(ingModel.api_key_enc);
                } catch {}
            }
            // Seguridad BYOK: jamás usar API keys del servidor como fallback para extracción.
            // Si el creador no configuró una key válida, usar extracción heurística local ($0).
            if (!apiKey) {
                return { provider: 'basic' };
            }

            return {
                provider,
                model: ingModel.model,
                apiKey,
                temperature: ingModel.temperature ?? 0.2
            };
        }
    } catch (err) {
        console.warn(`[Ingestion Extractor] Error recuperando config para RAG ${ragId}:`, err.message);
    }
    return { provider: 'basic' };
};

/**
 * Evalúa si un nombre de concepto es puramente numérico o estadístico/ruidoso.
 * Excluye números puros, porcentajes y símbolos matemáticos aislados, conservando
 * conceptos alfanuméricos como "Web 2.0" o "Fórmula 1".
 *
 * @param {string} name
 * @returns {boolean}
 */
const isNumericConcept = (name) => {
    if (!name) return true;
    const trimmed = name.trim();
    
    // Si contiene alguna letra del alfabeto (inglés o español), NO es un concepto puramente numérico.
    const hasLetters = /[a-zA-ZáéíóúÁÉÍÓÚñÑ]/.test(trimmed);
    if (hasLetters) {
        return false;
    }
    
    // Si no tiene letras y consiste mayormente en dígitos, símbolos matemáticos o puntuación, se excluye.
    return /^[0-9.,\sσ%+\-*/=()±<>\[\]{}]*$/.test(trimmed);
};

/**
 * Extracción básica sin LLM basada en expresiones regulares.
 *
 * @param {string} text
 * @returns {object} JSON con entidades, relaciones, mapping y resumen.
 */
const basicExtraction = (text) => {
    const entities = [];
    const mapping = {};
    let midCounter = 0;

    const properNouns = text.match(/\b[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+)*\b/g) || [];
    const unique = [...new Set(properNouns)];

    for (const name of unique.slice(0, 20)) {
        midCounter++;
        const mid = `m.qb_fallback_${String(midCounter).padStart(3, '0')}`;
        entities.push({ mid, name, type: 'Concepto' });
        mapping[mid] = name;
    }

    return { entities, relations: [], mapping, summary: text.slice(0, 200) };
};

const extractionStrategies = {
    gemini: async (chunkTextContent, chunkIndex, ingConfig) => {
        const geminiPrompt = `${ARoG_SYSTEM_PROMPT}\n\nTexto a procesar (chunk ${chunkIndex}):\n\n${chunkTextContent}\n\nRecuerda: RESPONDE ÚNICAMENTE con JSON válido.`;
        const geminiText = await LLMHelper.geminiChat(geminiPrompt, {
            temperature: ingConfig.temperature ?? 0.2,
            maxTokens: 4096,
            model: ingConfig.model || 'gemini-2.0-flash',
            apiKey: ingConfig.apiKey
        });

        let jsonStr = geminiText;
        const trimmed = geminiText.trim();
        if (trimmed.startsWith('```')) {
            const lines = trimmed.split('\n');
            const contentLines = lines.slice(1).filter(l => !l.trim().match(/^```/));
            jsonStr = contentLines.join('\n');
        }
        return LLMHelper.safeJsonParse(jsonStr);
    },
    deepseek: async (chunkTextContent, chunkIndex, ingConfig) => {
        return LLMHelper.deepseekJson(
            ARoG_SYSTEM_PROMPT,
            `Texto a procesar (chunk ${chunkIndex}):\n\n${chunkTextContent}`,
            {
                temperature: ingConfig.temperature ?? 0.2,
                maxTokens: 4096,
                model: ingConfig.model || 'deepseek-chat',
                apiKey: ingConfig.apiKey,
                provider: 'deepseek'
            }
        );
    },
    openai: async (chunkTextContent, chunkIndex, ingConfig) => {
        return LLMHelper.deepseekJson(
            ARoG_SYSTEM_PROMPT,
            `Texto a procesar (chunk ${chunkIndex}):\n\n${chunkTextContent}`,
            {
                temperature: ingConfig.temperature ?? 0.2,
                maxTokens: 4096,
                model: ingConfig.model || 'gpt-4o',
                apiKey: ingConfig.apiKey,
                provider: 'openai'
            }
        );
    }
};

/**
 * Procesa un chunk de texto para extracción de entidades y relaciones (ARoG).
 *
 * @param {string} chunkTextContent
 * @param {number} chunkIndex
 * @param {object} ingConfig - Configuración de ingesta del RAG.
 * @returns {Promise<object>} Resultado de la extracción.
 */
const extractWithARoG = async (chunkTextContent, chunkIndex, ingConfig) => {
    const provider = ingConfig?.provider || 'basic';

    if (provider === 'basic') {
        const result = basicExtraction(chunkTextContent);
        return {
            entities: result.entities || [],
            relations: result.relations || [],
            mapping: result.mapping || {},
            summary: result.summary || chunkTextContent.slice(0, 200)
        };
    }

    if (!ingConfig.apiKey) {
        logger.warn({ chunkIndex, provider }, `[Ingestion Extractor] Falta API Key para proveedor '${provider}'. Aplicando fallback local básico.`);
        const fallbackResult = basicExtraction(chunkTextContent);
        return {
            entities: fallbackResult.entities || [],
            relations: fallbackResult.relations || [],
            mapping: fallbackResult.mapping || {},
            summary: fallbackResult.summary || chunkTextContent.slice(0, 200)
        };
    }

    const strategy = extractionStrategies[provider];
    if (!strategy) {
        throw new Error(`Proveedor de ingesta '${ingConfig.provider}' no está soportado en este entorno.`);
    }

    let result;

    try {
        result = await strategy(chunkTextContent, chunkIndex, ingConfig);
    } catch (llmErr) {
        logger.warn({ err: llmErr.message, chunkIndex, provider }, `[Ingestion Extractor] Falló la extracción avanzada en el chunk ${chunkIndex}. Aplicando fallback local básico.`);
        const fallbackResult = basicExtraction(chunkTextContent);
        return {
            entities: fallbackResult.entities || [],
            relations: fallbackResult.relations || [],
            mapping: fallbackResult.mapping || {},
            summary: fallbackResult.summary || chunkTextContent.slice(0, 200)
        };
    }

    // Validación defensiva (type guards) del output JSON del LLM
    if (!result || typeof result !== 'object') {
        result = { entities: [], relations: [], mapping: {}, summary: '' };
    }
    const rawEntities = Array.isArray(result.entities) ? result.entities : [];
    const rawMapping = (result.mapping && typeof result.mapping === 'object') ? result.mapping : {};
    const rawRelations = Array.isArray(result.relations) ? result.relations : [];

    // 1. Filtrar entidades numéricas/ruidosas
    const filteredEntities = rawEntities.filter(e => {
        const name = e.name || rawMapping[e.mid] || '';
        return !isNumericConcept(name);
    });
    const excludedMids = new Set(
        rawEntities.filter(e => {
            const name = e.name || rawMapping[e.mid] || '';
            return isNumericConcept(name);
        }).map(e => e.mid)
    );

    // 2. Limpiar el mapping de MIDs excluidos
    const filteredMapping = {};
    for (const [mid, realName] of Object.entries(rawMapping)) {
        if (!excludedMids.has(mid) && !isNumericConcept(realName)) {
            filteredMapping[mid] = realName;
        } else {
            excludedMids.add(mid);
        }
    }

    // 3. Filtrar relaciones que dependan de MIDs excluidos
    const filteredRelations = rawRelations.filter(r => 
        !excludedMids.has(r.sourceMid) && !excludedMids.has(r.targetMid)
    );

    return {
        entities: filteredEntities,
        relations: filteredRelations,
        mapping: filteredMapping,
        summary: result.summary || chunkTextContent.slice(0, 200)
    };
};

module.exports = {
    ARoG_SYSTEM_PROMPT,
    resolveIngestionConfig,
    extractWithARoG,
    basicExtraction
};
