'use strict';

/**
 * @file StructuredJsonFormatStrategy.js
 * @description Implementación concreta de `IDocumentFormatStrategy` para JSON estructurados:
 *   - MITRE ATT&CK STIX 2.1 Bundles (`type: "bundle"`, `objects[]`: `attack-pattern`, `course-of-action`, `intrusion-set`, `malware`, `tool`, `relationship`)
 *   - NIST SP 800-53 Rev. 5 OSCAL Catalogs (`catalog.groups[].controls[]`)
 *   - CISA Known Exploited Vulnerabilities (`vulnerabilities[]` con `cveID`)
 *   - OWASP ASVS 5.0 (`Requirements[]`)
 *   - JSON genéricos (arrays de registros o árboles clave-valor)
 *
 * Extrae `:Concepto` y relaciones de forma 100% determinística desde el esquema JSON ($0 costo LLM, máxima precisión).
 */

const { IDocumentFormatStrategy } = require('../../../lib/interfaces/IDocumentFormatStrategy');
const { chunkText } = require('../Chunker');

function slugMid(prefix, raw) {
  const clean = String(raw || 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return `m.${prefix}_${clean || 'item'}`;
}

class StructuredJsonFormatStrategy extends IDocumentFormatStrategy {
  getName() {
    return 'structured_json';
  }

  canHandle({ fileName = '', mimeType = '', contentSample = '' } = {}) {
    const lower = String(fileName).toLowerCase();
    if (lower.endsWith('.json') || mimeType.includes('application/json')) return true;
    const trimmed = String(contentSample || '').trim();
    return (trimmed.startsWith('{') && trimmed.includes('":')) || (trimmed.startsWith('[') && trimmed.includes('{'));
  }

  async extractUnits({ fileName = 'data.json', sourceId = 'json_src', content = '', binaryBuffer = null, curationPolicy = {} }) {
    const raw = content || (binaryBuffer ? binaryBuffer.toString('utf8') : '');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      // Fallback a texto chunked si el JSON está truncado
      const chunks = chunkText(raw, curationPolicy.chunkSize || 2400, curationPolicy.chunkOverlap || 200);
      return {
        units: chunks.map((c, i) => ({ chunkId: `${sourceId}_json_fallback_${i}`, content: c, concepts: [], relations: [] })),
        metadata: { format: 'json_fallback' },
      };
    }

    // 1. MITRE ATT&CK STIX 2.1 Bundle
    if (parsed && parsed.type === 'bundle' && Array.isArray(parsed.objects)) {
      return this._extractStixBundle(parsed.objects, sourceId, fileName, curationPolicy);
    }

    // 2. NIST OSCAL Catalog (SP 800-53)
    if (parsed && parsed.catalog && Array.isArray(parsed.catalog.groups)) {
      return this._extractOscalCatalog(parsed.catalog, sourceId, fileName);
    }

    // 3. CISA KEV Catalog (`vulnerabilities[]`)
    if (parsed && Array.isArray(parsed.vulnerabilities)) {
      return this._extractCisaKev(parsed.vulnerabilities, sourceId, curationPolicy);
    }

    // 4. OWASP ASVS (`Requirements[]`)
    if (parsed && Array.isArray(parsed.Requirements)) {
      return this._extractOwaspAsvs(parsed.Requirements, sourceId);
    }

    // 5. Generic JSON Array / Object
    return this._extractGenericJson(parsed, sourceId, fileName, curationPolicy);
  }

  _extractStixBundle(objects, sourceId, fileName, policy = {}) {
    const maxUnits = policy.maxUnitsPerFile || 3500;
    const stixIdToConcept = new Map();
    const units = [];

    // Primer pase: mapear entidades activas (ignorar revocadas o deprecadas)
    const activeEntities = objects.filter(
      (o) =>
        o &&
        !o.revoked &&
        !o.x_mitre_deprecated &&
        ['attack-pattern', 'course-of-action', 'intrusion-set', 'malware', 'tool', 'x-mitre-tactic'].includes(o.type)
    );

    for (const obj of activeEntities) {
      const extRef = (obj.external_references || []).find((r) => r.external_id && /^[TMGS]\d+/i.test(r.external_id));
      const code = extRef?.external_id || obj.id;
      const mid = slugMid('mitre', code);
      const conceptType =
        obj.type === 'attack-pattern'
          ? 'Tecnica_MITRE'
          : obj.type === 'course-of-action'
          ? 'Mitigacion_MITRE'
          : obj.type === 'intrusion-set'
          ? 'Actor_Amenaza'
          : obj.type === 'x-mitre-tactic'
          ? 'Tactica_MITRE'
          : 'Herramienta_Malware';

      stixIdToConcept.set(obj.id, {
        name: extRef?.external_id ? `${extRef.external_id} - ${obj.name}` : String(obj.name || code),
        type: conceptType,
        mid,
      });
    }

    // Indexar relaciones STIX entre entidades activas
    const relsBySource = new Map();
    for (const rel of objects) {
      if (rel?.type !== 'relationship' || rel.revoked) continue;
      const srcC = stixIdToConcept.get(rel.source_ref);
      const tgtC = stixIdToConcept.get(rel.target_ref);
      if (!srcC || !tgtC) continue;
      const relType = String(rel.relationship_type || 'RELATES_TO').replace(/[^A-Z0-9_]/gi, '_').toUpperCase();
      if (!relsBySource.has(rel.source_ref)) relsBySource.set(rel.source_ref, []);
      if (relsBySource.get(rel.source_ref).length < 12) {
        relsBySource.get(rel.source_ref).push({
          sourceMid: srcC.mid,
          targetMid: tgtC.mid,
          type: relType,
          targetLabel: tgtC.name,
        });
      }
    }

    for (const obj of activeEntities) {
      if (units.length >= maxUnits) break;
      const selfConcept = stixIdToConcept.get(obj.id);
      if (!selfConcept) continue;

      const phases = (obj.kill_chain_phases || []).map((p) => p.phase_name).filter(Boolean);
      const platforms = Array.isArray(obj.x_mitre_platforms) ? obj.x_mitre_platforms.join(', ') : '';
      const detection = obj.x_mitre_detection ? `\nDetección: ${String(obj.x_mitre_detection).slice(0, 700)}` : '';
      const desc = String(obj.description || '').replace(/\s+/g, ' ').trim().slice(0, 1800);

      const outgoing = relsBySource.get(obj.id) || [];
      const concepts = [selfConcept];
      const relations = [];

      for (const phase of phases) {
        const tacticMid = slugMid('tactic', phase);
        concepts.push({ name: phase, type: 'Tactica_MITRE', mid: tacticMid });
        relations.push({ sourceMid: selfConcept.mid, targetMid: tacticMid, type: 'PERTENECE_A_TACTICA' });
      }
      for (const r of outgoing) {
        concepts.push({ name: r.targetLabel, type: 'Entidad_MITRE', mid: r.targetMid });
        relations.push({ sourceMid: r.sourceMid, targetMid: r.targetMid, type: r.type });
      }

      const text = [
        `[${fileName}] ${selfConcept.type}: ${selfConcept.name}`,
        phases.length ? `Tácticas: ${phases.join(', ')}` : '',
        platforms ? `Plataformas: ${platforms}` : '',
        `Descripción: ${desc}`,
        detection,
      ]
        .filter(Boolean)
        .join('\n');

      units.push({
        chunkId: `${sourceId}_${selfConcept.mid}_${units.length}`,
        content: text,
        concepts,
        relations,
        relevanceScore: 0.95,
      });
    }

    return { units, metadata: { format: 'stix_2.1', extractedCount: units.length } };
  }

  _extractOscalCatalog(catalog, sourceId, fileName) {
    const units = [];
    const renderParts = (parts = []) =>
      parts
        .map((p) => {
          const own = p.prose ? String(p.prose) : '';
          const sub = Array.isArray(p.parts) ? renderParts(p.parts) : '';
          return [own, sub].filter(Boolean).join(' ');
        })
        .filter(Boolean)
        .join('\n');

    for (const group of catalog.groups || []) {
      const famId = String(group.id || 'fam').toUpperCase();
      const famTitle = `${famId} - ${group.title || 'Control Family'}`;
      const famMid = slugMid('nist_fam', famId);

      const walkControl = (ctrl, parentMid = famMid) => {
        const ctrlId = String(ctrl.id || '').toUpperCase();
        const ctrlName = `${ctrlId}: ${ctrl.title || ''}`.trim();
        const ctrlMid = slugMid('nist_ctrl', ctrlId);
        const prose = renderParts(ctrl.parts || []).replace(/\s+/g, ' ').trim().slice(0, 2200);

        units.push({
          chunkId: `${sourceId}_${ctrlMid}`,
          content: `[NIST SP 800-53 Rev.5 | ${famTitle}] Control ${ctrlName}\n${prose}`,
          concepts: [
            { name: ctrlName, type: 'Control_NIST_800_53', mid: ctrlMid },
            { name: famTitle, type: 'Familia_NIST', mid: famMid },
          ],
          relations: [{ sourceMid: ctrlMid, targetMid: parentMid, type: 'PERTENECE_A_FAMILIA' }],
          relevanceScore: 0.95,
        });

        for (const enh of ctrl.controls || []) {
          walkControl(enh, ctrlMid);
        }
      };

      for (const ctrl of group.controls || []) {
        walkControl(ctrl, famMid);
      }
    }

    return { units, metadata: { format: 'oscal_800_53', fileName, extractedCount: units.length } };
  }

  _extractCisaKev(vulns, sourceId, policy = {}) {
    // Agrupar de a 4 vulnerabilidades por chunk para optimizar densidad semántica y conteo de nodos
    const groupSize = policy.kevGroupSize || 4;
    const units = [];

    for (let i = 0; i < vulns.length; i += groupSize) {
      const slice = vulns.slice(i, i + groupSize);
      const concepts = [];
      const relations = [];
      const lines = ['[Catálogo CISA KEV — Vulnerabilidades Explotadas Activamente]'];

      for (const v of slice) {
        const cve = String(v.cveID || '').trim();
        if (!cve) continue;
        const cveMid = slugMid('cve', cve);
        const vendor = String(v.vendorProject || 'Unknown').trim();
        const vendorMid = slugMid('vendor', vendor);
        concepts.push({ name: cve, type: 'Vulnerabilidad_CVE', mid: cveMid });
        concepts.push({ name: vendor, type: 'Fabricante', mid: vendorMid });
        relations.push({ sourceMid: cveMid, targetMid: vendorMid, type: 'AFECTA_A' });

        if (Array.isArray(v.cwes)) {
          for (const cwe of v.cwes.slice(0, 2)) {
            const cweMid = slugMid('cwe', cwe);
            concepts.push({ name: cwe, type: 'Debilidad_CWE', mid: cweMid });
            relations.push({ sourceMid: cveMid, targetMid: cweMid, type: 'CLASIFICADA_COMO' });
          }
        }

        lines.push(
          `• ${cve} (${vendor} - ${v.product || ''}): ${v.vulnerabilityName || ''}. ` +
            `Ransomware: ${v.knownRansomwareCampaignUse || 'Unknown'}. ` +
            `Descripción: ${v.shortDescription || ''}. Acción requerida: ${v.requiredAction || ''}`
        );
      }

      units.push({
        chunkId: `${sourceId}_kev_${Math.floor(i / groupSize)}`,
        content: lines.join('\n'),
        concepts,
        relations,
        relevanceScore: 0.9,
      });
    }

    return { units, metadata: { format: 'cisa_kev', extractedCount: units.length } };
  }

  _extractOwaspAsvs(chapters, sourceId) {
    const units = [];
    const walkItems = (chapterName, sectionName, items = []) => {
      const lines = [`[OWASP ASVS 5.0] ${chapterName} — ${sectionName}`];
      const concepts = [{ name: `ASVS: ${sectionName}`, type: 'Seccion_OWASP_ASVS', mid: slugMid('asvs', sectionName) }];
      for (const req of items) {
        if (req.Items && Array.isArray(req.Items)) {
          walkItems(chapterName, `${sectionName} > ${req.Name || req.Shortcode || ''}`, req.Items);
          continue;
        }
        if (req.Description) {
          const cwes = Array.isArray(req.CWE) ? req.CWE.map((c) => `CWE-${c}`) : [];
          for (const cwe of cwes.slice(0, 2)) {
            concepts.push({ name: cwe, type: 'Debilidad_CWE', mid: slugMid('cwe', cwe) });
          }
          lines.push(`• [${req.Shortcode || ''}] ${req.Description} ${cwes.length ? `(${cwes.join(', ')})` : ''}`);
        }
      }
      if (lines.length > 1) {
        units.push({
          chunkId: `${sourceId}_asvs_${units.length}`,
          content: lines.join('\n').slice(0, 2800),
          concepts,
          relations: [],
          relevanceScore: 0.92,
        });
      }
    };

    for (const ch of chapters) {
      walkItems(ch.Name || ch.Shortcode || 'ASVS', ch.Shortcode || 'Chapter', ch.Items || []);
    }
    return { units, metadata: { format: 'owasp_asvs', extractedCount: units.length } };
  }

  _extractGenericJson(parsed, sourceId, fileName, policy = {}) {
    const maxUnits = policy.maxUnitsPerFile || 1500;
    const records = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.objects)
      ? parsed.objects
      : Array.isArray(parsed?.data)
      ? parsed.data
      : Array.isArray(parsed?.mappings)
      ? parsed.mappings
      : [parsed];

    const serializedBlocks = [];
    let buffer = `[Fuente JSON: ${fileName}]\n`;
    const chunkTarget = policy.chunkSize || 2400;

    for (let i = 0; i < records.length; i++) {
      const itemStr = typeof records[i] === 'string' ? records[i] : JSON.stringify(records[i]);
      if (buffer.length + itemStr.length > chunkTarget && buffer.length > 80) {
        serializedBlocks.push(buffer.trim());
        if (serializedBlocks.length >= maxUnits) break;
        buffer = `[Fuente JSON: ${fileName}]\n`;
      }
      buffer += itemStr.slice(0, chunkTarget) + '\n';
    }
    if (buffer.trim().length > 40 && serializedBlocks.length < maxUnits) {
      serializedBlocks.push(buffer.trim());
    }

    return {
      units: serializedBlocks.map((txt, idx) => ({
        chunkId: `${sourceId}_json_${idx}`,
        content: txt,
        concepts: [],
        relations: [],
      })),
      metadata: { format: 'generic_json', extractedCount: serializedBlocks.length },
    };
  }
}

module.exports = { StructuredJsonFormatStrategy, slugMid };
