/**
 * @file documentParser.test.js
 * @description Pruebas unitarias para DocumentParserService.
 */

'use strict';

const path = require('path');
const fs = require('fs');
const DocumentParserService = require('../utils/documentParser');

describe('DocumentParserService', () => {
    const scratchDir = path.resolve(__dirname, '..', 'scratch');
    const txtPath = path.join(scratchDir, 'test_doc.txt');
    const pdfPath = path.join(scratchDir, 'test_doc.pdf');

    beforeAll(() => {
        if (!fs.existsSync(scratchDir)) {
            fs.mkdirSync(scratchDir, { recursive: true });
        }
        fs.writeFileSync(txtPath, 'Contenido de prueba de texto plano.', 'utf-8');
        
        // Un PDF mínimo simulado (solo cabecera para pasar fs checks)
        // Ya que pdf-parse fallará con PDF corrupto, probamos su flujo de error.
        fs.writeFileSync(pdfPath, '%PDF-1.4 de mentira', 'utf-8');
    });

    afterAll(() => {
        if (fs.existsSync(txtPath)) fs.unlinkSync(txtPath);
        if (fs.existsSync(pdfPath)) fs.unlinkSync(pdfPath);
    });

    it('debe leer correctamente archivos de texto plano (.txt)', async () => {
        const text = await DocumentParserService.parse(txtPath);
        expect(text).toBe('Contenido de prueba de texto plano.');
    });

    it('debe lanzar error de lectura para PDFs corruptos o falsos', async () => {
        await expect(DocumentParserService.parse(pdfPath))
            .rejects
            .toThrow(/Fallo en la extracción de contenido/);
    });

    it('debe lanzar error si el archivo no existe', async () => {
        const fakePath = path.join(scratchDir, 'no_existe_archivo.txt');
        await expect(DocumentParserService.parse(fakePath))
            .rejects
            .toThrow(/El archivo no existe/);
    });
});
