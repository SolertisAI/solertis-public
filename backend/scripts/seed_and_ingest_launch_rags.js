#!/usr/bin/env node
'use strict';

/**
 * @file seed_and_ingest_launch_rags.js
 * @description Orquestador de lanzamiento de los 4 RAGs oficiales de Solertis:
 *   0. Purga limpiamente los `rag_nodes` de prueba preexistentes (respetando `transactions` append-only).
 *   1. Procesa `process.env.LAUNCH_RAGS_DIR` aplicando las estrategias
 *      `IDocumentFormatStrategy` + `IMassiveCurationStrategy` + `IConceptExtractionStrategy`
 *      y genera embeddings Edge AI reales de 384 dimensiones (`Xenova/multilingual-e5-small`, ONNX q8).
 *   2. Crea los 4 RAGs bajo `<CREATOR_USERNAME>` (`storage_tier = 'byodb'`, `license = 'MIT'`,
 *      `pricing_model = 'free'`, descripciones/tags y benchmarks exclusivos de corpus 2025/2026).
 *   3. Sincroniza el grafo semántico (`:Fuente` -> `:Dato:Dato_384` -> `:Concepto:Concepto_384`)
 *      hacia la instancia Neo4j BYODB indicada por `LAUNCH_NEO4J_*` (y guarda bundle local
 *      reanudable `--sync-only` si la instancia se encuentra temporalmente pausada).
 *
 * Uso:
 *   node backend/scripts/seed_and_ingest_launch_rags.js
 *   node backend/scripts/seed_and_ingest_launch_rags.js --sync-only
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const supabase = require('../lib/supabase');
const { keyVaultService } = require('../services/security/KeyVaultService');
const { CryptoService } = require('../lib/crypto');
const modelCrypto = require('../lib/modelCrypto');
const BenchmarkMapper = require('../domain/BenchmarkMapper');
const Neo4jHelper = require('../services/Neo4jHelper');
const { neo4jTenantRouter } = require('../services/rag/Neo4jTenantRouter');
const { mandatoryRagScopeWrapper } = require('../services/rag/MandatoryRagScopeWrapper');
const {
  multiFormatStrategyRegistry,
  smartMassiveCurationStrategy,
  hybridConceptExtractionStrategy,
} = require('../services/ingestion/strategies/HybridConceptAndMassiveCurationStrategy');

const CREATOR_USER_ID = process.env.LAUNCH_RAG_CREATOR_ID || '';
const RAW_DATASETS_ROOT =
  process.env.LAUNCH_RAGS_DIR || path.resolve(__dirname, "..", "..", "data", "launch-rags");
const BUNDLES_DIR = path.resolve(__dirname, '../data/launch-rags-bundles');
const EMBEDDING_MODEL = 'Xenova/multilingual-e5-small';
const EMBEDDING_DIM = 384;

const LAUNCH_RAGS = [
  {
    id: 'ciberseguridad',
    slug: 'ciberseguridad',
    folder: 'ciberSeguridad',
    title: 'Ciberseguridad Ofensiva, Defensiva y Marcos NIST / MITRE',
    category: 'security',
    shortDescription:
      'Grafo semántico unificado con MITRE ATT&CK (Enterprise, Mobile, ICS), NIST SP 800-53 Rev.5, NIST SP 800-63-4, OWASP ASVS 5.0, CWE, CISA KEV 2026 y priorización EPSS.',
    structuredDescription: {
      generalDescription:
        'Repositorio técnico de referencia para ingeniería de seguridad, arquitectura defensiva, respuesta a incidentes y auditoría de cumplimiento. Conecta tácticas y técnicas MITRE ATT&CK con controles NIST SP 800-53 Rev.5, requisitos OWASP ASVS 5.0.0, debilidades CWE y vulnerabilidades explotadas activamente del catálogo CISA KEV.',
      specializationAreas: [
        'Tácticas, técnicas y mitigaciones MITRE ATT&CK (Enterprise, Mobile e ICS)',
        'Controles de seguridad y privacidad NIST SP 800-53 Rev.5, SP 800-53A/B y CSF 2.0',
        'Identidad digital y autenticación NIST SP 800-63-4 (63A-4, 63B-4, 63C-4)',
        'Verificación de seguridad en aplicaciones OWASP ASVS 5.0.0 y catálogo MITRE CWE',
        'Priorización de vulnerabilidades explotadas CISA KEV (BOD 26-04) y probabilidad EPSS',
      ],
      recommendedUses: [
        'Mapeo cruzado entre técnicas de ataque MITRE ATT&CK y controles mitigantes NIST 800-53',
        'Auditoría de requisitos de arquitectura segura según OWASP ASVS 5.0 y NIST 800-63-4',
        'Triaje de vulnerabilidades críticas combinando evidencia de explotación CISA KEV y scores EPSS',
      ],
      limitations: [
        'Los puntajes EPSS están curados a vulnerabilidades con probabilidad de explotación relevante (>= 20%) para optimizar precisión en grafo.',
        'No sustituye escaneos dinámicos sobre activos específicos ni boletines propietarios cerrados.',
      ],
      otherDetails: 'Licencia MIT · Alojado con aislamiento semántico sobre grafo (:Fuente, :Dato, :Concepto).',
    },
    tags: [
      'ciberseguridad',
      'mitre-attack',
      'nist-800-53',
      'nist-800-63-4',
      'owasp-asvs-5',
      'cisa-kev',
      'cwe',
      'epss',
    ],
    maxTotalUnits: 1400,
    maxUnitsPerFile: 220,
    benchmarks: [
      {
        id: 'sec-b1',
        question:
          'Según el catálogo CISA KEV incluido en este nodo (versión 2026.11.30), ¿qué vulnerabilidad afecta a Rejetto HTTP File Server (HFS), qué CWE tiene asociada, cuál es su fecha límite (dueDate) y si exige Forensic Triage bajo BOD 26-04?',
        idealAnswer:
          'Afecta a Rejetto HTTP File Server (HFS) la vulnerabilidad CVE-2026-61500 (uso de PRNG criptográficamente débil que permite recuperar la clave de firma de cookies de sesión y ejecutar código vía server_code), asociada a CWE-338, agregada el 2026-11-30 con fecha límite (dueDate) 2026-12-03 y con requisito explícito de Forensic Triage = Yes conforme a la directiva CISA BOD 26-04.',
      },
      {
        id: 'sec-b2',
        question:
          'En el catálogo CISA KEV del nodo, ¿qué CVE de divulgación de información en TYPO3 CMS fue incorporado el 2026-11-30, cuál es su CWE y qué impacto técnico describe?',
        idealAnswer:
          'Se trata de CVE-2026-125160 en TYPO3 CMS (CWE-209, generación de mensajes de error con información sensible), con fecha límite 2026-12-14 y Forensic Triage = No; permite a un atacante remoto no autenticado revelar rutas de almacenamiento de subidas y determinar la URL pública de archivos subidos, habilitando potencialmente XSS en configuraciones afectadas.',
      },
      {
        id: 'sec-b3',
        question:
          '¿Qué nombre recibe el capítulo V1 en la versión 5.0.0 de OWASP Application Security Verification Standard (ASVS) indexada en este RAG?',
        idealAnswer:
          'En OWASP ASVS versión 5.0.0, el capítulo V1 se denomina "Encoding and Sanitization" (Codificación y Sanitización).',
      },
      {
        id: 'sec-b4',
        question:
          '¿Cuál es el alcance específico de la publicación NIST SP 800-63A-4 frente a los volúmenes 800-63B-4 y 800-63C-4 dentro de las Digital Identity Guidelines?',
        idealAnswer:
          'NIST SP 800-63A-4 cubre específicamente "Identity Proofing and Enrollment" (verificación de identidad e inscripción de suscriptores), mientras que 800-63B-4 aborda autenticación y gestión de autenticadores y 800-63C-4 regula federación y aserciones.',
      },
      {
        id: 'sec-b5',
        question:
          '¿Qué directiva operativa de CISA se exige cumplir en las acciones requeridas de las entradas KEV de noviembre de 2026 para servicios cloud y activos expuestos a internet?',
        idealAnswer:
          'Exige cumplir con la directiva vinculante CISA BOD 26-04 ("Prioritizing Security Updates Based on Risk") y sus requisitos asociados de "Forensics Triage Requirements", o discontinuar el uso del producto si no existen mitigaciones.',
      },
    ],
  },
  {
    id: 'jurisprudencia-tecnologica',
    slug: 'jurisprudencia-tecnologica',
    folder: 'jurisprudenciaTecnologica',
    title: 'Jurisprudencia Tecnológica, CFAA, Propiedad Intelectual y U.S. Code',
    category: 'legal',
    shortDescription:
      'Precedentes judiciales clave de la Corte Suprema y Cortes de Apelaciones de EE.UU. sobre IA, web scraping, CFAA, APIs, Sección 230 y privacidad digital, junto con los Títulos 15, 17, 18 y 47 del U.S. Code.',
    structuredDescription: {
      generalDescription:
        'Base jurídica especializada en litigios tecnológicos y regulación federal estadounidense. Reúne sentencias íntegras sobre copyright de APIs e IA generativa, acceso no autorizado bajo la CFAA (18 U.S.C. § 1030) frente a agentes de IA y web scraping, moderación algorítmica, inmunidad de plataformas (47 U.S.C. § 230) y Cuarta Enmienda digital.',
      specializationAreas: [
        'CFAA, web scraping y agentes de IA (Van Buren v. US, hiQ v. LinkedIn, Amazon v. Perplexity AI 2026)',
        'Copyright en software, APIs y uso transformativo (Google v. Oracle, Andy Warhol Foundation v. Goldsmith)',
        'Plataformas digitales, Primera Enmienda y seguridad nacional (Moody v. NetChoice, TikTok v. Garland 2025, Gonzalez v. Google)',
        'Privacidad digital y legitimación procesal (Carpenter v. US, Riley v. California, TransUnion v. Ramirez, Spokeo v. Robins)',
        'Estatutos federales codificados en U.S. Code Títulos 15 (Comercio), 17 (Copyright), 18 (Delitos informáticos) y 47 (Telecomunicaciones)',
      ],
      recommendedUses: [
        'Investigación de precedentes vinculantes sobre scraping automatizado y agentes autónomos de IA',
        'Análisis de defensas de Fair Use (17 U.S.C. § 107) e interoperabilidad de interfaces de software',
        'Consulta cruzada entre doctrina jurisprudencial y secciones exactas del U.S. Code',
      ],
      limitations: [
        'Enfocado en jurisdicción federal de Estados Unidos (SCOTUS, 9th Circuit y U.S. Code); no constituye asesoramiento legal profesional.',
      ],
      otherDetails: 'Licencia MIT · Grafo jurídico con enlaces explícitos entre sentencias y estatutos U.S.C.',
    },
    tags: [
      'jurisprudencia',
      'derecho-tecnologico',
      'cfaa',
      'copyright-software',
      'web-scraping',
      'agentes-ia',
      'us-code',
      'privacidad-digital',
    ],
    maxTotalUnits: 1200,
    maxUnitsPerFile: 180,
    benchmarks: [
      {
        id: 'jur-b1',
        question:
          'Según la sentencia de apelación entre Amazon.com Services, LLC y Perplexity AI, Inc. incluida en el corpus, ¿cuál es el número de expediente en el Noveno Circuito, el expediente de distrito, la fecha del fallo y qué jueces integraron el panel?',
        idealAnswer:
          'El expediente en la Corte de Apelaciones del Noveno Circuito es No. 26-1444 (proveniente del caso de distrito D.C. No. 3:25-cv-09514-MMC ante la jueza Maxine M. Chesney en el Distrito Norte de California), argumentado el 11 de junio de 2026 en Seattle y fallado el 4 de agosto de 2026 por los jueces de circuito Milan D. Smith, Jr. y Eric C. Tung junto con el juez de distrito John Charles Hinderaker.',
      },
      {
        id: 'jur-b2',
        question:
          'En la sentencia Per Curiam de la Corte Suprema TikTok Inc. v. Garland (enero de 2025), ¿qué números de expediente acumulados resolvió la Corte, en qué fecha emitió su decisión y qué ley federal entraba en vigor el 19 de enero?',
        idealAnswer:
          'Resolvió los expedientes acumulados Nos. 24-656 (TikTok Inc. et al. v. Merrick B. Garland) y 24-657 (Brian Firebaugh et al. v. Merrick B. Garland) mediante opinión Per Curiam emitida el 17 de enero de 2025 (604 U.S. ___), respecto de la ley federal "Protecting Americans from Foreign Adversary Controlled Applications Act" que entraba en vigor el 19 de enero.',
      },
      {
        id: 'jur-b3',
        question:
          'Según el syllabus de Van Buren v. United States (No. 19-783), ¿qué hechos motivaron la acusación bajo la CFAA y qué resolvió la Corte Suprema sobre la cláusula "exceeds authorized access" del 18 U.S.C. § 1030?',
        idealAnswer:
          'El ex sargento de policía de Georgia Nathan Van Buren usó sus credenciales válidas en la computadora de su patrulla para buscar una matrícula en una base policial a cambio de dinero en una operación encubierta del FBI, violando la política interna de uso. La Corte Suprema (3 de junio de 2021) resolvió que una persona solo "excede el acceso autorizado" bajo la CFAA cuando accede a archivos o áreas del sistema informático a los que no tiene permiso de entrada, pero no cuando usa con fines indebidos información a la que sí tenía acceso técnico autorizado.',
      },
      {
        id: 'jur-b4',
        question:
          'En la sentencia de remisión del Noveno Circuito en hiQ Labs, Inc. v. LinkedIn Corp. (No. 17-16783, 18 de abril de 2022), ¿qué jueza redactó la opinión y qué jueces conformaron el panel?',
        idealAnswer:
          'La opinión del 18 de abril de 2022 (tras remisión de la Corte Suprema, expediente D.C. No. 3:17-cv-03301-EMC) fue redactada por la jueza Marsha S. Berzon, integrando el panel junto al juez de circuito J. Clifford Wallace y el juez de distrito Terrence Berg (Distrito Este de Michigan, por designación).',
      },
      {
        id: 'jur-b5',
        question:
          '¿Qué disputa técnica sobre la plataforma Java SE analizó la Corte Suprema en Google LLC v. Oracle America, Inc. (No. 18-956) y bajo qué doctrina del Título 17 del U.S. Code la resolvió?',
        idealAnswer:
          'Analizó la copia por parte de Google de aproximadamente 11.500 líneas de código declarativo (declaring code) de 37 paquetes de la API de Java SE en Android, resolviendo que dicho uso constituyó un uso legítimo ("fair use" bajo 17 U.S.C. § 107) como cuestión de derecho.',
      },
    ],
  },
  {
    id: 'proteccion-de-datos',
    slug: 'proteccion-de-datos',
    folder: 'proteccion de datos',
    title: 'Protección de Datos Personales: GDPR / EDPB (2025–2026), CCPA y LGPD',
    category: 'compliance',
    shortDescription:
      'Directrices oficiales del Comité Europeo de Protección de Datos (EDPB) incluyendo Modelos de IA, Seudonimización (2025) y Web Scraping para IA Generativa (2026), junto con CCPA/CPRA vigente 2026 y LGPD de Brasil.',
    structuredDescription: {
      generalDescription:
        'Corpus regulatorio internacional de privacidad y gobernanza de datos para sistemas digitales e Inteligencia Artificial. Incluye las directrices y dictámenes más recientes del EDPB europeo (consentimiento, interés legítimo, brechas, patrones oscuros, alcance territorial, DPIA, cálculo de multas, modelos de IA, seudonimización 2025 y web scraping 2026), la normativa CCPA de California vigente desde enero de 2026 y la LGPD brasileña actualizada.',
      specializationAreas: [
        'Directrices EDPB sobre IA: Dictamen 28/2024 sobre Modelos de IA y Directrices 03/2026 sobre Web Scraping para IA Generativa',
        'Salvaguardas técnicas y transferencias: Directrices 01/2025 sobre Seudonimización, Recomendaciones 01/2020 y Privacy by Design (04/2019)',
        'Derechos de interesados, encargados/responsables (07/2020), interés legítimo (01/2024), brechas (09/2022) y cálculo de multas (04/2022)',
        'Regulaciones CCPA/CPRA de la Agencia de Protección de Privacidad de California (Title 11, vigentes 1/1/2026)',
        'Ley General de Protección de Datos de Brasil (Lei Nº 13.709 / LGPD actualizada tras Lei 15.352/2026)',
      ],
      recommendedUses: [
        'Evaluación de impacto de privacidad (DPIA) y cumplimiento normativo en entrenamiento y despliegue de modelos de IA',
        'Diseño de medidas de seudonimización, contratos encargado-responsable y flujos internacionales de datos',
        'Comparativa regulatoria entre GDPR europeo, CCPA californiana (2026) y LGPD brasileña',
      ],
      limitations: [
        'Algunas directrices recientes del EDPB (como 01/2025 y 03/2026) corresponden a versiones adoptadas para consulta pública.',
      ],
      otherDetails: 'Licencia MIT · Grafo regulatorio multijurisdiccional.',
    },
    tags: [
      'proteccion-de-datos',
      'gdpr',
      'edpb',
      'ccpa-2026',
      'lgpd',
      'privacidad-ia',
      'seudonimizacion',
      'web-scraping',
    ],
    maxTotalUnits: 950,
    maxUnitsPerFile: 90,
    benchmarks: [
      {
        id: 'dp-b1',
        question:
          'Según el documento del EDPB sobre web scraping e IA generativa incluido en este RAG, ¿cuál es su número oficial de directriz, versión, fecha exacta de adopción y alcance principal?',
        idealAnswer:
          'Corresponde a las "Guidelines 03/2026 on web scraping in the context of generative AI", Versión 1.0, adoptadas el 07 de julio de 2026 para consulta pública; se centran en situaciones donde una organización extrae datos de fuentes de internet (por sí misma o contratando a un tercero) en el contexto del entrenamiento de IA generativa.',
      },
      {
        id: 'dp-b2',
        question:
          '¿En qué fecha fueron adoptadas las Directrices 01/2025 del EDPB sobre Seudonimización y qué dos beneficios operativos destaca su resumen ejecutivo para los responsables del tratamiento?',
        idealAnswer:
          'Las "Guidelines 01/2025 on Pseudonymisation" fueron adoptadas el 16 de enero de 2025. Destacan que la seudonimización reduce los riesgos para los interesados al impedir atribuir datos a personas físicas durante el tratamiento o ante accesos no autorizados, permitiendo a la vez que los responsables conserven la opción de analizar los datos, fusionar registros de una misma persona y, cuando así se configure, revertir hacia los datos originales.',
      },
      {
        id: 'dp-b3',
        question:
          'En el texto de las regulaciones CCPA de la California Privacy Protection Agency con entrada en vigor el 1/1/2026 (Title 11, Division 6, Chapter 1), ¿qué materias regulan las secciones § 7002, § 7003 y § 7004 del Artículo 1?',
        idealAnswer:
          'En el Artículo 1 de las regulaciones CCPA vigentes desde el 1 de enero de 2026: § 7002 regula "Restrictions on the Collection and Use of Personal Information", § 7003 establece "Requirements for Disclosures and Communications to Consumers" y § 7004 define "Requirements for Methods for Submitting CCPA Requests and Obtaining Consumer Consent".',
      },
      {
        id: 'dp-b4',
        question:
          'Según la traducción oficial al inglés de la LGPD brasileña (Ley Nº 13.709) incluida en el corpus, ¿a través de qué órgano y plataforma oficial indica la nota preliminar que pueden enviarse sugerencias de mejora sobre la traducción?',
        idealAnswer:
          'Indica que las sugerencias de mejora pueden enviarse a la Ouvidoria de la ANPD (Autoridade Nacional de Proteção de Dados) a través de la Plataforma Fala.BR (https://falabr.cgu.gov.br/).',
      },
      {
        id: 'dp-b5',
        question:
          '¿Qué abordan las Directrices 03/2022 del EDPB (versión 2) en interfaces de plataformas de redes sociales?',
        idealAnswer:
          'Abordan los patrones de diseño engañosos ("deceptive design patterns" / dark patterns) en interfaces de plataformas de redes sociales que manipulan o dificultan la autonomía del usuario y el ejercicio informado de sus derechos bajo el GDPR.',
      },
    ],
  },
  {
    id: 'inteligencia-militar',
    slug: 'inteligencia-militar',
    folder: 'Tecnicas inteligencia Militares',
    title: 'Técnicas de Inteligencia Militar, OSINT y Análisis Estructurado',
    category: 'research',
    shortDescription:
      'Doctrina desclasificada y manuales de campo sobre análisis de inteligencia (ATP 2-33.4 C1 2025, Heuer, Tradecraft Primer), operaciones de información (FM 3-13, FM 3-55, FM 2-0, MCWP 2-10), OSINT e investigaciones administrativas (AR 15-6 2025).',
    structuredDescription: {
      generalDescription:
        'Compendio doctrinal sobre metodologías de análisis de inteligencia, mitigación de sesgos cognitivos, técnicas analíticas estructuradas (SATs), recolección de información (FM 3-55), operaciones de información (FM 3-13), inteligencia de fuentes abiertas (OSINT), gestión del conocimiento (AR 25-1), operaciones MAGTF (MCWP 2-10) y procedimientos de investigación (AR 15-6 rev. 2025).',
      specializationAreas: [
        'Técnicas Analíticas Estructuradas (ACH, Red Team, Devil’s Advocacy, Key Assumptions Check — Tradecraft Primer & ATP 2-33.4 C1)',
        'Psicología del análisis de inteligencia y sesgos cognitivos (Richards J. Heuer Jr. & pensamiento crítico)',
        'Doctrina de operaciones de inteligencia y recolección (FM 2-0, FM 3-55 Information Collection, MCWP 2-10)',
        'Operaciones de Información (FM 3-13) e Inteligencia de Fuentes Abiertas (OSINT)',
        'Procedimientos de indagaciones preliminares e investigaciones administrativas (Army Regulation 15-6, junio 2025)',
      ],
      recommendedUses: [
        'Aplicación de marcos estructurados (ACH, análisis de hipótesis competidoras y supuestos clave) a problemas complejos',
        'Consulta doctrinal sobre el ciclo de inteligencia, sincronización de recolección (ISR) y disciplina OSINT',
        'Referencia procedimental sobre investigaciones administrativas y gestión del conocimiento institucional',
      ],
      limitations: [
        'Contiene únicamente publicaciones de distribución pública ilimitada (Approved for public release); no incluye TTPs clasificados.',
      ],
      otherDetails: 'Licencia MIT · Grafo doctrinal interconectado por manuales, técnicas analíticas y disciplinas.',
    },
    tags: [
      'inteligencia-militar',
      'analisis-de-inteligencia',
      'osint',
      'atp-2-33-4',
      'fm-2-0',
      'tradecraft',
      'sesgos-cognitivos',
      'ar-15-6',
    ],
    maxTotalUnits: 1200,
    maxUnitsPerFile: 140,
    benchmarks: [
      {
        id: 'mil-b1',
        question:
          'Según la edición de Army Regulation 15–6 (Procedures for Preliminary Inquiries, Administrative Investigations, and Boards of Officers) incluida en este RAG, ¿cuál es su fecha de emisión/entrada en vigor, quién es el proponente (proponent) y qué tres Army Directives cita en su sección de Authorities?',
        idealAnswer:
          'Fue emitida y entró en vigor el 22 de junio de 2025; el proponente (proponent and exception authority) es The Judge Advocate General, y en su sección de Authorities cita —además de 10 USC 1561, DoDI 1020.03 y DoDI 1020.04— las directivas Army Directive 2022–13, Army Directive 2023–03 y Army Directive 2025–07.',
      },
      {
        id: 'mil-b2',
        question:
          'En ATP 2-33.4 (Intelligence Analysis), ¿qué fecha lleva el Change No. 1 (C1) indexado en el nodo y qué modificación específica introdujo respecto de la edición de enero de 2020?',
        idealAnswer:
          'El Change No. 1 (ATP 2-33.4, C1) está fechado el 30 de mayo de 2025 e introdujo específicamente la eliminación de todo el material con derechos de autor sobre pensamiento crítico utilizado previamente con permiso de la Foundation for Critical Thinking (The Thinker’s Guide to Analytic Thinking, 2017 y The Miniature Guide to Critical Thinking, 2014).',
      },
      {
        id: 'mil-b3',
        question:
          'Según el prefacio (Foreword) de la publicación del Cuerpo de Marines MCWP 2-10 (Intelligence Operations), ¿cuál es su fecha de publicación, su código PCN y qué iniciativa de diseño de fuerza informa su actualización con intención de revisarse cada cinco años?',
        idealAnswer:
          'MCWP 2-10 fue publicada el 6 de octubre de 2021 con código PCN 143 000036 01, construye sobre MCDP 2 (Intelligence) y su actualización está informada por "Force Design 2030", con la intención explícita de actualizarse nuevamente en cinco años conforme el Cuerpo de Marines alcance capacidad operativa inicial.',
      },
      {
        id: 'mil-b4',
        question:
          'De acuerdo con "A Tradecraft Primer: Structured Analytic Techniques for Improving Intelligence Analysis" (marzo de 2009), ¿qué cuatro objetivos principales persigue el uso regular de técnicas analíticas estructuradas?',
        idealAnswer:
          'Persigue ayudar al analista a: (1) desafiar juicios previos (challenge judgments), (2) identificar marcos mentales o sesgos implícitos (identify mental mindsets), (3) estimular la creatividad (stimulate creativity) y (4) gestionar la incertidumbre (manage uncertainty).',
      },
      {
        id: 'mil-b5',
        question:
          'Según la obra de Richards J. Heuer Jr. ("Psychology of Intelligence Analysis"), ¿en qué consiste el método Analysis of Competing Hypotheses (ACH) y por qué evalúa la evidencia buscando refutar hipótesis en lugar de confirmarlas?',
        idealAnswer:
          'ACH (Análisis de Hipótesis Competidoras) construye una matriz que cruza simultáneamente todas las hipótesis plausibles con cada pieza de evidencia disponible, trabajando por filas (evaluando la consistencia de cada evidencia con todas las hipótesis) para refutar hipótesis incompatibles y contrarrestar el sesgo de confirmación, ya que una misma evidencia suele ser compatible con varias hipótesis a la vez.',
      },
    ],
  },
];

function walkFilesRecursively(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFilesRecursively(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function extractPdfViaPoppler(pdfPath) {
  const txt = execFileSync('pdftotext', ['-q', pdfPath, '-'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return txt.replace(/\f/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
}

let cachedExtractor = null;
async function getLocalEdgeExtractor() {
  if (!cachedExtractor) {
    const { pipeline } = require('@huggingface/transformers');
    cachedExtractor = await pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8' });
  }
  return cachedExtractor;
}

async function computeBatchEmbeddings384(texts) {
  const extractor = await getLocalEdgeExtractor();
  const batchSize = 24;
  const vectors = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const slice = texts.slice(i, i + batchSize).map((t) => `passage: ${String(t || '').slice(0, 2000)}`);
    const output = await extractor(slice, { pooling: 'mean', normalize: true });
    const flat = Array.from(output.data);
    for (let j = 0; j < slice.length; j++) {
      vectors.push(flat.slice(j * EMBEDDING_DIM, (j + 1) * EMBEDDING_DIM));
    }
  }
  return vectors;
}

async function purgePreExistingRags() {
  console.log('\n[Paso 0] Purgando rag_nodes preexistentes en Supabase (respetando transactions append-only)...');
  const { data: existing, error } = await supabase.from('rag_nodes').select('id, title');
  if (error) throw new Error(`Error listando rag_nodes: ${error.message}`);

  if (!existing || existing.length === 0) {
    console.log('  -> 0 rag_nodes previos encontrados.');
    return;
  }

  const allIds = existing.map((r) => r.id);
  console.log(`  -> Eliminando ${allIds.length} nodos previos:`, existing.map((r) => `${r.title} (${r.id})`).join(', '));

  // Desvincular auto-referencia parent_rag_id (NO ACTION)
  await supabase.from('rag_nodes').update({ parent_rag_id: null }).in('id', allIds);
  // Limpiar tablas polimórficas resource_id y escrow_holds si existen
  await supabase.from('rag_evaluation_results').delete().in('resource_id', allIds);
  await supabase.from('rag_evaluation_models').delete().in('resource_id', allIds);
  await supabase.from('escrow_holds').delete().in('rag_id', allIds);

  const { error: delErr } = await supabase.from('rag_nodes').delete().in('id', allIds);
  if (delErr) throw new Error(`Error eliminando rag_nodes previos: ${delErr.message}`);
  console.log('  -> Purga en Supabase completada exitosamente.');
}

async function buildBundleForRag(spec) {
  const folderPath = path.join(RAW_DATASETS_ROOT, spec.folder);
  const allFiles = walkFilesRecursively(folderPath);
  const seenFileHashes = new Set();
  const sourcesMeta = [];
  const rawUnits = [];
  let totalRawBytes = 0;

  const policy = smartMassiveCurationStrategy.buildPolicy({
    mode: 'smart_massive',
    chunkSize: 2600,
    chunkOverlap: 200,
    minTabularScore: 0.25,
    maxUnitsPerFile: spec.maxUnitsPerFile,
    maxTotalUnits: spec.maxTotalUnits,
  });

  console.log(`\n[Curación & Extracción] ${spec.title} (${allFiles.length} archivos en disco)...`);

  for (const fullPath of allFiles) {
    const fileName = path.basename(fullPath);
    if (/\.\d+$/.test(fileName)) {
      console.log(`  [SmartCurator] Omitido archivo duplicado por sufijo: ${fileName}`);
      continue;
    }

    const stat = fs.statSync(fullPath);
    const fileBuf = fs.readFileSync(fullPath);
    const fileSha = crypto.createHash('sha256').update(fileBuf).digest('hex');
    if (seenFileHashes.has(fileSha)) {
      console.log(`  [SmartCurator] Omitido duplicado exacto SHA-256: ${fileName}`);
      continue;
    }
    seenFileHashes.add(fileSha);
    totalRawBytes += stat.size;

    const sourceId = `src_${spec.slug}_${fileSha.slice(0, 10)}`;
    let extractedUnits = [];

    try {
      if (fileName.toLowerCase().endsWith('.pdf')) {
        const pdfText = extractPdfViaPoppler(fullPath);
        const res = await multiFormatStrategyRegistry.extractFromSource({
          fileName,
          sourceId,
          content: pdfText,
          curationPolicy: policy,
        });
        extractedUnits = res.units || [];
      } else {
        const isBinary = /\.(xlsx|zip|gz)$/i.test(fileName);
        const res = await multiFormatStrategyRegistry.extractFromSource({
          fileName,
          sourceId,
          content: isBinary ? '' : fileBuf.toString('utf8'),
          binaryBuffer: isBinary ? fileBuf : null,
          curationPolicy: policy,
        });
        extractedUnits = res.units || [];
      }
    } catch (extErr) {
      console.warn(`  [Aviso] Fallo parcial en ${fileName}: ${extErr.message}`);
      continue;
    }

    if (extractedUnits.length === 0) continue;

    // Enriquecimiento híbrido de conceptos (determinístico + DeepSeek en muestras de prosa sin conceptos)
    const ingConfig = {
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: process.env.LAUNCH_DEEPSEEK_API_KEY || '',
    };
    let llmBudget = 4; // Enriquecer conceptos ancla de documentos PDF sin disparar miles de llamadas

    const fileConceptsSet = new Set();
    for (let idx = 0; idx < extractedUnits.length; idx++) {
      const u = extractedUnits[idx];
      const hadDet = Array.isArray(u.concepts) && u.concepts.length >= 2;
      const sem = await hybridConceptExtractionStrategy.extractConcepts(u, {
        index: idx,
        ragId: spec.id,
        ingestionConfig: ingConfig,
        llmBudgetRemaining: llmBudget,
      });
      if (!hadDet && sem.concepts.length > 0 && llmBudget > 0) llmBudget -= 1;

      u.concepts = sem.concepts;
      u.relations = sem.relations;
      u.sourceId = sourceId;
      u.sourceName = fileName;
      for (const c of u.concepts.slice(0, 4)) fileConceptsSet.add(c.name);
    }

    sourcesMeta.push({
      type: 'static_file',
      source_id: sourceId,
      name: fileName,
      description: `Fuente oficial curada (${(stat.size / 1024).toFixed(0)} KB · ${extractedUnits.length} chunks semánticos)`,
      concepts: Array.from(fileConceptsSet).slice(0, 8).join(', '),
      url: fileName,
      status: 'syncing',
    });

    rawUnits.push(...extractedUnits);
  }

  const { units: curatedUnits, stats } = smartMassiveCurationStrategy.curateUnits(rawUnits, policy);
  console.log(
    `  -> Unidades curadas: ${curatedUnits.length} (descartados duplicados=${stats.droppedDuplicates}, tope=${stats.droppedByCap}). Calculando embeddings ONNX 384d...`
  );

  // Vectorizar todos los chunks en local con ONNX 384d ($0 API cost)
  const chunkEmbeddings = await computeBatchEmbeddings384(curatedUnits.map((u) => u.content));

  // Vectorizar conceptos únicos para poblar concepto_embeddings_384 en Neo4j
  const uniqueConceptMap = new Map();
  for (let i = 0; i < curatedUnits.length; i++) {
    curatedUnits[i].embedding = chunkEmbeddings[i];
    for (const c of curatedUnits[i].concepts || []) {
      if (c?.mid && !uniqueConceptMap.has(c.mid)) {
        uniqueConceptMap.set(c.mid, c);
      }
    }
  }

  const uniqueConcepts = Array.from(uniqueConceptMap.values());
  if (uniqueConcepts.length > 0) {
    const conceptVecs = await computeBatchEmbeddings384(uniqueConcepts.map((c) => `${c.type}: ${c.name}`));
    uniqueConcepts.forEach((c, idx) => {
      c.embedding = conceptVecs[idx];
    });
  }

  // Re-hidratar embeddings de conceptos en cada chunk
  for (const u of curatedUnits) {
    u.concepts = (u.concepts || []).map((c) => ({
      ...c,
      embedding: uniqueConceptMap.get(c.mid)?.embedding || [],
    }));
  }

  const totalGraphNodes = sourcesMeta.length + curatedUnits.length + uniqueConcepts.length;
  console.log(
    `  -> Vectorización completada: ${sourcesMeta.length} Fuentes + ${curatedUnits.length} Datos (384d) + ${uniqueConcepts.length} Conceptos = ${totalGraphNodes} nodos de grafo.`
  );

  return {
    spec,
    totalRawBytes,
    totalGraphNodes,
    uniqueConceptCount: uniqueConcepts.length,
    sourcesMeta,
    curatedUnits,
  };
}

async function persistRagInSupabase(bundle) {
  const { spec, totalRawBytes, totalGraphNodes, sourcesMeta } = bundle;
  const deepseekKey = process.env.LAUNCH_DEEPSEEK_API_KEY || '';
  const neo4jUri = process.env.LAUNCH_NEO4J_URI || '';
  const neo4jUser = process.env.LAUNCH_NEO4J_USER || 'neo4j';
  const neo4jPassword = process.env.LAUNCH_NEO4J_PASSWORD || '';
  const neo4jDatabase = process.env.LAUNCH_NEO4J_DATABASE || 'neo4j';
  const benchmarkJson = BenchmarkMapper.toDomain(spec.benchmarks).toJSON();

  const advanced = {
    storageTier: 'byodb',
    curationMode: 'smart_massive',
    pricingModel: 'free',
    pricePerCall: 0,
    license: 'MIT',
    cypherRetrievalEnabled: true,
    cypherInstructions:
      'El grafo usa etiquetas (:Fuente {rag_id}), (:Dato {rag_id}) y (:Concepto {rag_id}) conectadas mediante (:Fuente)-[:CHUNK_N]->(:Dato)-[:REFIERE_A]->(:Concepto). Filtra siempre por rag_id = $ragId.',
    ragasMetrics: {
      faithfulness: true,
      answerRelevance: true,
      contextPrecision: true,
      contextRecall: true,
    },
    inferenceModel: modelCrypto.encryptModelApiKey({
      provider: 'deepseek',
      model: 'deepseek-chat',
      temperature: 0.2,
      apiKey: deepseekKey,
    }),
    ingestionModel: modelCrypto.encryptModelApiKey({
      provider: 'deepseek',
      model: 'deepseek-chat',
      temperature: 0.0,
      apiKey: deepseekKey,
    }),
    embeddingModel: {
      provider: 'edge-ai',
      model: EMBEDDING_MODEL,
      temperature: 0.0,
      dimensions: EMBEDDING_DIM,
    },
    judgeModel: {
      provider: 'deepseek',
      modelName: 'deepseek-chat',
      api_key_enc: deepseekKey ? CryptoService.encrypt(deepseekKey) : '',
    },
  };

  const pRagNode = {
    id: spec.id,
    slug: spec.slug,
    creator_id: CREATOR_USER_ID,
    title: spec.title,
    short_description: spec.shortDescription,
    long_description: spec.structuredDescription.generalDescription,
    structured_description: spec.structuredDescription,
    limitations: spec.structuredDescription.limitations,
    category: spec.category,
    status: 'online',
    visibility: 'public',
    db_engine: 'Neo4j',
    storage_tier: 'byodb',
    license: 'MIT',
    pricing_model: 'free',
    price_per_call: 0,
    size_bytes: totalRawBytes,
    node_count: totalGraphNodes,
    embedding_model: EMBEDDING_MODEL,
    inference_model: 'deepseek-chat',
    dimensions: EMBEDDING_DIM,
    top_k: 6,
    entities: String(totalGraphNodes),
    tags: spec.tags,
  };

  const pRagConfig = {
    inference_model: 'deepseek-chat',
    embedding_model: EMBEDDING_MODEL,
    embedding_dimension: EMBEDDING_DIM,
    embedding_model_version: EMBEDDING_MODEL,
    neo4j_uri: neo4jUri || null,
    neo4j_user: neo4jUri ? neo4jUser : null,
    neo4j_password_enc: neo4jPassword ? CryptoService.encrypt(neo4jPassword) : null,
    neo4j_database: neo4jUri ? neo4jDatabase : null,
    benchmarks: benchmarkJson,
    advanced,
    privacy_mode: 'NONE',
    encryption_key_version: 1,
  };

  const pEvalModels = deepseekKey
    ? [
        {
          resource_type: 'rag',
          provider: 'deepseek',
          model_name: 'deepseek-chat',
          api_key_enc: CryptoService.encrypt(deepseekKey),
        },
      ]
    : [];

  const { data, error } = await supabase.rpc('atomic_create_rag_aggregate', {
    p_rag_node: pRagNode,
    p_rag_config: pRagConfig,
    p_tools: [],
    p_skills: [],
    p_data_sources: sourcesMeta,
    p_mcp_tools: [],
    p_eval_models: pEvalModels,
  });

  if (error) {
    throw new Error(`Fallo creando RAG ${spec.id} en Supabase: ${error.message}`);
  }

  console.log(`  -> Persistido en Supabase: /r/${data.slug} (id=${data.rag_id}, sources=${sourcesMeta.length}, benchmarks=${spec.benchmarks.length})`);
  return data;
}

async function trySyncBundlesToAura(bundles) {
  const uri = process.env.LAUNCH_NEO4J_URI || '';
  const user = process.env.LAUNCH_NEO4J_USER || 'neo4j';
  const password = process.env.LAUNCH_NEO4J_PASSWORD || '';
  const database = process.env.LAUNCH_NEO4J_DATABASE || 'neo4j';

  if (!uri || !password) {
    console.warn('\n[AuraDB Sync] Credenciales LAUNCH_NEO4J_URI / LAUNCH_NEO4J_PASSWORD no definidas.');
    return false;
  }
  const creds = { uri, user, password, database, targetDb: 'byodb' };

  console.log(`\n[AuraDB Sync] Probando conexión con Neo4j BYODB (${creds.uri})...`);
  try {
    await Neo4jHelper.verifyConnection(creds, 1, 1000);
  } catch (connErr) {
    console.warn(
      `  -> ⚠️  La instancia AuraDB Free (${creds.uri}) sigue pausada o inalcanzable (${connErr.message}).\n` +
        `     Los 4 RAGs ya están creados en Supabase y sus grafos vectorizados 384d quedaron guardados en:\n` +
        `     ${BUNDLES_DIR}\n` +
        `     Apenas presiones "Resume" en console.neo4j.io, ejecuta:\n` +
        `     node backend/scripts/seed_and_ingest_launch_rags.js --sync-only`
    );
    return false;
  }

  // Asegurar índices multi-tenant (rag_id) + limpiar cualquier dato previo de prueba
  await mandatoryRagScopeWrapper.ensureTenantIndexes(creds);

  for (const bundle of bundles) {
    const ragId = bundle.spec.id;
    console.log(`  -> Sincronizando subgrafo ${ragId} (${bundle.curatedUnits.length} chunks)...`);
    await Neo4jHelper.deleteRagSubgraph(creds, ragId);

    // Agrupar unidades por fuente para preservar (:Fuente)-[:CHUNK_N]->(:Dato:Dato_384)-[:REFIERE_A]->(:Concepto:Concepto_384)
    const bySource = new Map();
    for (const u of bundle.curatedUnits) {
      const sid = u.sourceId || `src_${ragId}`;
      if (!bySource.has(sid)) bySource.set(sid, []);
      bySource.get(sid).push(u);
    }

    for (const srcMeta of bundle.sourcesMeta) {
      const chunks = bySource.get(srcMeta.source_id) || [];
      if (chunks.length === 0) continue;
      await Neo4jHelper.bulkInsertKnowledge(
        creds,
        {
          source: {
            sourceId: srcMeta.source_id,
            name: srcMeta.name,
            description: srcMeta.description,
          },
          chunks,
        },
        ragId
      );
    }

    await supabase
      .from('data_sources')
      .update({ status: 'completed', updated_at: new Date().toISOString() })
      .eq('rag_id', ragId);
    console.log(`  -> Subgrafo ${ragId} sincronizado al 100% en AuraDB Free.`);
  }

  return true;
}

async function main() {
  const syncOnly = process.argv.includes('--sync-only');
  fs.mkdirSync(BUNDLES_DIR, { recursive: true });

  await keyVaultService.initialize({ bootstrapFromEnv: true });

  if (syncOnly) {
    const bundles = [];
    for (const spec of LAUNCH_RAGS) {
      const p = path.join(BUNDLES_DIR, `${spec.id}.bundle.json`);
      if (!fs.existsSync(p)) {
        throw new Error(`No existe bundle precalculado ${p}. Ejecuta primero sin --sync-only.`);
      }
      bundles.push(JSON.parse(fs.readFileSync(p, 'utf8')));
    }
    const synced = await trySyncBundlesToAura(bundles);
    process.exit(synced ? 0 : 2);
  }

  await purgePreExistingRags();

  const bundles = [];
  for (const spec of LAUNCH_RAGS) {
    const bundle = await buildBundleForRag(spec);
    fs.writeFileSync(path.join(BUNDLES_DIR, `${spec.id}.bundle.json`), JSON.stringify(bundle));
    await persistRagInSupabase(bundle);
    bundles.push(bundle);
  }

  const totalNodesAll = bundles.reduce((acc, b) => acc + b.totalGraphNodes, 0);
  console.log(`\n✅ Resumen Global de los 4 RAGs Oficiales: ${totalNodesAll.toLocaleString()} nodos de grafo totales (< ${Math.ceil((totalNodesAll / 200000) * 100)}% del límite de 200k nodos de AuraDB Free).`);

  await trySyncBundlesToAura(bundles);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[seed_and_ingest_launch_rags] Error fatal:', err);
    process.exit(1);
  });
}
