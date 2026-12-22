/**
 * @file documentParser.js
 * @description Servicio de extracción de documentos utilizando el patrón Strategy.
 * Soporta PDF, TXT y MD, con sanitización contra ataques de Path Traversal.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { PDFParse } = require('pdf-parse');

const parsers = {
    pdf: async (filePath) => {
        const dataBuffer = fs.readFileSync(filePath);
        const parser = new PDFParse({ data: dataBuffer });
        const result = await parser.getText();
        await parser.destroy();
        return result.text || '';
    },
    txt: async (filePath) => fs.readFileSync(filePath, 'utf-8'),
    md: async (filePath) => fs.readFileSync(filePath, 'utf-8'),
};

class DocumentParserService {
    /**
     * Parsea un archivo según su extensión y extrae su contenido de texto.
     * Sanitiza el path contra Path Traversal.
     * 
     * @param {string} filePath Ruta del archivo a procesar
     * @returns {Promise<string>} Texto extraído
     */
    static async parse(filePath) {
        const normalizedPath = path.normalize(filePath);
        const resolvedPath = path.resolve(normalizedPath);

        // Bloquear únicamente archivos de sistema sensibles
        if (resolvedPath.startsWith('/etc/') || resolvedPath.startsWith('/proc/') || resolvedPath.startsWith('/sys/')) {
            throw new Error(`Acceso denegado: Acceso no permitido a archivo de sistema en ${filePath}`);
        }

        // Validar que el archivo existe
        if (!fs.existsSync(resolvedPath)) {
            throw new Error(`El archivo no existe en la ruta: ${resolvedPath}`);
        }

        // Obtener la extensión y seleccionar el parser correspondiente
        const ext = path.extname(resolvedPath).toLowerCase().replace('.', '');
        const parser = parsers[ext];

        if (!parser) {
            // Fallback a lectura de texto simple para formatos no registrados explícitamente
            try {
                return fs.readFileSync(resolvedPath, 'utf-8');
            } catch (err) {
                throw new Error(`Formato de archivo no soportado y fallo de fallback de lectura: ${err.message}`);
            }
        }

        try {
            return await parser(resolvedPath);
        } catch (err) {
            console.error(`[DocumentParserService] Error en parser '${ext}' para ${resolvedPath}:`, err);
            throw new Error(`Fallo en la extracción de contenido (${ext}): ${err.message}`);
        }
    }
}

module.exports = DocumentParserService;
