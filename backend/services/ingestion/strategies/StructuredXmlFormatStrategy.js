'use strict';

/**
 * @file StructuredXmlFormatStrategy.js
 * @description Implementación concreta de `IDocumentFormatStrategy` para XML normativos y técnicos:
 *   - U.S. Code USLM XML (`usc15.xml`, `usc17.xml`, `usc18.xml`, `usc47.xml` -> secciones `<section>` con cita legal `18 U.S.C. § 1030`, etc.)
 *   - MITRE CWE XML Catalog (`<Weakness ID="79" Name="...">`)
 *   - XML genérico
 */

const { IDocumentFormatStrategy } = require('../../../lib/interfaces/IDocumentFormatStrategy');
const { slugMid } = require('./StructuredJsonFormatStrategy');
const { chunkText } = require('../Chunker');

function stripXmlTags(xmlFragment) {
  return String(xmlFragment || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/\s+/g, ' ')
    .trim();
}

class StructuredXmlFormatStrategy extends IDocumentFormatStrategy {
  getName() {
    return 'structured_xml';
  }

  canHandle({ fileName = '', mimeType = '', contentSample = '' } = {}) {
    const lower = String(fileName).toLowerCase();
    if (lower.endsWith('.xml') || mimeType.includes('xml')) return true;
    const trimmed = String(contentSample || '').trim();
    return trimmed.startsWith('<?xml') || trimmed.startsWith('<uscDoc') || trimmed.startsWith('<Weakness_Catalog');
  }

  async extractUnits({ fileName = 'document.xml', sourceId = 'xml_src', content = '', binaryBuffer = null, curationPolicy = {} }) {
    const raw = content || (binaryBuffer ? binaryBuffer.toString('utf8') : '');

    // 1. MITRE CWE XML (`<Weakness ID="..." Name="...">`)
    if (raw.includes('<Weakness_Catalog') || raw.includes('<Weakness ID="')) {
      return this._extractCweXml(raw, sourceId, curationPolicy);
    }

    // 2. USLM U.S. Code XML (`<uscDoc` / `<section identifier="/us/usc/t18/s1030">`)
    if (raw.includes('<uscDoc') || raw.includes('/us/usc/t')) {
      return this._extractUslmXml(raw, sourceId, fileName, curationPolicy);
    }

    // 3. Generic XML fallback
    const plain = stripXmlTags(raw);
    const chunks = chunkText(plain, curationPolicy.chunkSize || 2600, curationPolicy.chunkOverlap || 200);
    return {
      units: chunks.slice(0, curationPolicy.maxUnitsPerFile || 2000).map((txt, idx) => ({
        chunkId: `${sourceId}_xml_${idx}`,
        content: `[${fileName}] ${txt}`,
        concepts: [],
        relations: [],
      })),
      metadata: { format: 'generic_xml' },
    };
  }

  _extractCweXml(raw, sourceId, policy = {}) {
    const maxUnits = policy.maxUnitsPerFile || 1500;
    const units = [];
    const regex = /<Weakness\b([^>]*)>([\s\S]*?)<\/Weakness>/g;
    let match;

    while ((match = regex.exec(raw)) !== null) {
      if (units.length >= maxUnits) break;
      const attrs = match[1];
      const body = match[2];
      if (/Status="Deprecated"/i.test(attrs)) continue;

      const idMatch = attrs.match(/\bID="(\d+)"/);
      const nameMatch = attrs.match(/\bName="([^"]+)"/);
      if (!idMatch) continue;

      const cweId = `CWE-${idMatch[1]}`;
      const cweName = `${cweId}: ${nameMatch ? nameMatch[1] : 'Software Weakness'}`;
      const descMatch = body.match(/<Description>([\s\S]*?)<\/Description>/);
      const extDescMatch = body.match(/<Extended_Description>([\s\S]*?)<\/Extended_Description>/);
      const mitMatch = body.match(/<Potential_Mitigations>([\s\S]*?)<\/Potential_Mitigations>/);

      const desc = stripXmlTags(descMatch ? descMatch[1] : '');
      const extDesc = stripXmlTags(extDescMatch ? extDescMatch[1] : '').slice(0, 900);
      const mitigations = stripXmlTags(mitMatch ? mitMatch[1] : '').slice(0, 700);

      const cweMid = slugMid('cwe', cweId);
      const text = [
        `[MITRE CWE Catalog] ${cweName}`,
        `Descripción: ${desc}`,
        extDesc ? `Detalle técnico: ${extDesc}` : '',
        mitigations ? `Mitigaciones recomendadas: ${mitigations}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      units.push({
        chunkId: `${sourceId}_${cweMid}`,
        content: text,
        concepts: [{ name: cweName, type: 'Debilidad_CWE', mid: cweMid }],
        relations: [],
        relevanceScore: 0.93,
      });
    }

    return { units, metadata: { format: 'mitre_cwe_xml', extractedCount: units.length } };
  }

  _extractUslmXml(raw, sourceId, fileName, policy = {}) {
    const maxUnits = policy.maxUnitsPerFile || 1600;
    const chunkTarget = policy.chunkSize || 2800;

    // Detectar número de título (ej. 15, 17, 18, 47)
    const titleMatch = raw.match(/\/us\/usc\/t(\d+)/) || fileName.match(/usc(\d+)/i);
    const titleNum = titleMatch ? titleMatch[1] : '';
    const titleConceptMid = slugMid('usc_title', `title_${titleNum || fileName}`);
    const titleConceptName = titleNum ? `Title ${titleNum} U.S. Code` : fileName;

    // Priorizar secciones de alto valor tecnológico/jurídico cuando el archivo XML supera decenas de MB
    const techPriorityKeywords =
      /\b(computer|cyber|electronic|wire|fraud|digital|copyright|software|program|telecommunication|interactive computer|privacy|data|encryption|access|interception|trade secret|artificial intelligence|automated|algorithm|network|online|broadband|infringement|fair use)\b/i;

    const sectionRegex = /<section\b([^>]*)>([\s\S]*?)<\/section>/g;
    const candidates = [];
    let match;

    while ((match = sectionRegex.exec(raw)) !== null) {
      const attrs = match[1];
      const body = match[2];
      const idAttr = (attrs.match(/identifier="([^"]+)"/) || [])[1] || '';
      const secNumMatch = idAttr.match(/\/s([^/"]+)$/);
      const secNum = secNumMatch ? secNumMatch[1] : '';

      const headingMatch = body.match(/<heading[^>]*>([\s\S]*?)<\/heading>/);
      const heading = stripXmlTags(headingMatch ? headingMatch[1] : '');
      const cleanBody = stripXmlTags(body);
      if (cleanBody.length < 80 || /repealed|omitted|transferred/i.test(heading)) continue;

      const isTechRelevant = techPriorityKeywords.test(heading) || techPriorityKeywords.test(cleanBody.slice(0, 1500));
      candidates.push({
        secNum,
        heading,
        cleanBody,
        score: isTechRelevant ? 1.0 : 0.4,
      });
    }

    // Ordenar priorizando relevancia tecnológica y luego orden estatutario
    candidates.sort((a, b) => b.score - a.score);
    const selected = candidates.slice(0, maxUnits);

    const units = [];
    for (const sec of selected) {
      if (units.length >= maxUnits) break;
      const citation = titleNum && sec.secNum ? `${titleNum} U.S.C. § ${sec.secNum}` : `${titleConceptName} ${sec.secNum}`;
      const secMid = slugMid('usc_sec', `${titleNum}_${sec.secNum || units.length}`);
      const headerLine = `[${citation}] ${sec.heading}`;
      const bodySlices = chunkText(sec.cleanBody, chunkTarget, 180);

      // Tomar hasta 2 bloques por sección para preservar amplitud temática sin explotar nodos
      for (let idx = 0; idx < Math.min(bodySlices.length, 2); idx++) {
        if (units.length >= maxUnits) break;
        units.push({
          chunkId: `${sourceId}_${secMid}_${idx}`,
          content: `${headerLine}\n${bodySlices[idx]}`,
          concepts: [
            { name: `${citation} - ${sec.heading}`.slice(0, 120), type: 'Estatuto_USC', mid: secMid },
            { name: titleConceptName, type: 'Codigo_Legal', mid: titleConceptMid },
          ],
          relations: [{ sourceMid: secMid, targetMid: titleConceptMid, type: 'PERTENECE_A_TITULO' }],
          relevanceScore: sec.score,
        });
      }
    }

    return {
      units,
      metadata: {
        format: 'uslm_usc_xml',
        totalSectionsFound: candidates.length,
        extractedCount: units.length,
      },
    };
  }
}

module.exports = { StructuredXmlFormatStrategy, stripXmlTags };
