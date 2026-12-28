'use strict';

/**
 * Suite integral Fase 9:
 * - Arquitectura Multi-Tenant Neo4j de 2 Tiers (`render_community` + `byodb`) (`Neo4jTenantRouter`, `MandatoryRagScopeWrapper`)
 * - Cuotas Free Tier + Freno de Mano Global 85% + Waitlist (`CommunityQuotaAndHardCapGuard`)
 * - Igualdad estricta de credenciales LLM sin subsidio desde `.env` (`ReActInferenceTemplate`)
 * - Subsistema Strategy de Ingesta Multi-Formato y Curación Masiva (`IDocumentFormatStrategy`, `IMassiveCurationStrategy`, `IConceptExtractionStrategy`)
 */

const { Neo4jTenantRouter } = require('../services/rag/Neo4jTenantRouter');
const { MandatoryRagScopeWrapper } = require('../services/rag/MandatoryRagScopeWrapper');
const { CommunityQuotaAndHardCapGuard } = require('../services/rag/CommunityQuotaAndHardCapGuard');
const { ReActInferenceTemplate } = require('../services/chat/ReActInferenceTemplate');
const modelCrypto = require('../lib/modelCrypto');
const {
  multiFormatStrategyRegistry,
  smartMassiveCurationStrategy,
  hybridConceptExtractionStrategy,
} = require('../services/ingestion/strategies/HybridConceptAndMassiveCurationStrategy');

describe('Phase 9 — Multi-Tenant Neo4j, Quotas/Waitlist & Strategy Multi-Format Ingestion', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  test('Neo4jTenantRouter resuelve únicamente los 2 tiers (render_community en servidor y byodb cifrado) y cachea rutas por slug en Redis', async () => {
    process.env.COMMUNITY_NEO4J_URI = 'bolt://solertis-neo4j-community:7687';
    process.env.COMMUNITY_NEO4J_PASSWORD = 'community-secret-password';

    const memRedis = new Map();
    const mockRedis = {
      get: jest.fn(async (k) => memRedis.get(k) || null),
      setEx: jest.fn(async (k, _ttl, v) => { memRedis.set(k, v); }),
      del: jest.fn(async (...keys) => keys.forEach((k) => memRedis.delete(k))),
    };

    const mockSupabase = {
      rpc: jest.fn(async () => ({
        data: {
          rag_id: 'ciberseguridad',
          slug: 'ciberseguridad',
          target_db: 'byodb',
          status: 'ACTIVE',
          size_bytes: 52428800,
          node_count: 1850,
          visibility: 'public',
        },
        error: null,
      })),
    };

    const router = new Neo4jTenantRouter({
      supabase: mockSupabase,
      redisCache: mockRedis,
      crypto: { decrypt: (v) => `dec:${v}` },
    });

    const byodbCreds = router.resolveCredentials(
      'Neo4j',
      {
        neo4j_uri: 'neo4j+s://creator123.databases.neo4j.io',
        neo4j_user: 'neo4j',
        neo4j_password_enc: 'cipher-pass',
        neo4j_database: 'neo4j',
      },
      { storage_tier: 'byodb' }
    );
    expect(byodbCreds.targetDb).toBe('byodb');
    expect(byodbCreds.uri).toBe('neo4j+s://creator123.databases.neo4j.io');
    expect(byodbCreds.password).toBe('dec:cipher-pass');

    const commCreds = router.resolveCredentials('Neo4j', {}, { storage_tier: 'render_community' });
    expect(commCreds.targetDb).toBe('render_community');
    expect(commCreds.uri).toBe('bolt://solertis-neo4j-community:7687');

    // Primera llamada golpea Supabase RPC y cachea; segunda lee de Redis
    const r1 = await router.resolveRoute('ciberseguridad');
    const r2 = await router.resolveRoute('ciberseguridad');
    expect(r1.target_db).toBe('byodb');
    expect(r2.node_count).toBe(1850);
    expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
  });

  test('MandatoryRagScopeWrapper bloquea ausencia de ragId, literales concatenados y queries sin $ragId, e impone timeout <= 15s', async () => {
    const mockTxRun = jest.fn().mockResolvedValue({ records: [] });
    const mockSession = {
      executeRead: jest.fn((fn, cfg) => {
        mockSession.lastTimeout = cfg.timeout;
        return fn({ run: mockTxRun });
      }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const wrapper = new MandatoryRagScopeWrapper({
      neo4jHelper: {
        assertReadOnlyCypher: jest.fn(),
        createConnection: jest.fn(() => ({ driver: {}, session: mockSession })),
      },
    });

    await expect(
      wrapper.executeScoped({ uri: 'bolt://x:7687' }, '', 'MATCH (d:Dato {rag_id: $ragId}) RETURN d')
    ).rejects.toMatchObject({ code: 'MANDATORY_RAG_ID_MISSING', statusCode: 400 });

    await expect(
      wrapper.executeScoped({ uri: 'bolt://x:7687' }, 'rag-1', "MATCH (d:Dato {rag_id: 'rag-1'}) RETURN d")
    ).rejects.toMatchObject({ code: 'UNSAFE_RAG_ID_LITERAL', statusCode: 400 });

    await expect(
      wrapper.executeScoped({ uri: 'bolt://x:7687' }, 'rag-1', 'MATCH (d:Dato) RETURN d LIMIT 5')
    ).rejects.toMatchObject({ code: 'MISSING_RAG_SCOPE_PARAMETER', statusCode: 400 });

    await wrapper.executeScoped(
      { uri: 'bolt://x:7687' },
      'rag-tenant-42',
      'MATCH (d:Dato) WHERE d.rag_id = $ragId RETURN d LIMIT 5',
      { ragId: 'spoofed-other-rag' },
      { readOnly: true, timeoutMs: 99000 }
    );

    expect(mockSession.lastTimeout).toBe(15000);
    expect(mockTxRun).toHaveBeenCalledWith(
      'MATCH (d:Dato) WHERE d.rag_id = $ragId RETURN d LIMIT 5',
      expect.objectContaining({ ragId: 'rag-tenant-42', rag_id: 'rag-tenant-42' })
    );
  });

  test('CommunityQuotaAndHardCapGuard dispara 503 COMMUNITY_CAPACITY_WAITLIST al superar el 85% global y valida cuota de 60 MB por usuario', async () => {
    let simulatedUsage = {
      global_bytes: Math.floor(1.5 * 1024 * 1024 * 1024 * 0.87), // 87% > 85% hard cap
      global_nodes: 50000,
      global_rags: 25,
      user_bytes: 0,
      user_nodes: 0,
      user_rags: 0,
      waitlist_count: 3,
    };

    const guard = new CommunityQuotaAndHardCapGuard({
      supabase: {
        rpc: jest.fn(async () => ({ data: simulatedUsage, error: null })),
      },
    });

    const blockedByCap = await guard.checkAdmission({ userId: 'u-1', incomingBytes: 1024, isNewRag: true });
    expect(blockedByCap.allowed).toBe(false);
    expect(blockedByCap.status).toBe(503);
    expect(blockedByCap.code).toBe('COMMUNITY_CAPACITY_WAITLIST');
    expect(blockedByCap.waitlistRequired).toBe(true);

    // Con capacidad global libre (20%), pero el usuario excede su cuota de 60 MB
    simulatedUsage = {
      ...simulatedUsage,
      global_bytes: 100 * 1024 * 1024,
      user_bytes: 58 * 1024 * 1024,
    };
    const blockedByUserQuota = await guard.checkAdmission({
      userId: 'u-1',
      incomingBytes: 5 * 1024 * 1024,
      isNewRag: false,
    });
    expect(blockedByUserQuota.allowed).toBe(false);
    expect(blockedByUserQuota.code).toBe('USER_FREE_STORAGE_QUOTA_EXCEEDED');
  });

  test('ReActInferenceTemplate jamás lee DEEPSEEK_API_KEY de process.env y trata todos los nodos por igual (api_key_enc del creador o BYOK del consumidor)', () => {
    process.env.DEEPSEEK_API_KEY = 'sk-platform-deepseek-secret';

    const tpl = new ReActInferenceTemplate();
    const emptyKeyConfig = {
      inference_model: 'deepseek-chat',
      advanced: { inferenceModel: { provider: 'deepseek', model: 'deepseek-chat' } },
    };

    expect(() =>
      tpl.resolveModelCredentials(emptyKeyConfig, {}, { storage_tier: 'byodb' })
    ).toThrow(/BYOK/);

    expect(() =>
      tpl.resolveModelCredentials(emptyKeyConfig, {}, { storage_tier: 'render_community' })
    ).toThrow(/BYOK/);

    const sponsoredConfig = {
      inference_model: 'deepseek-chat',
      advanced: {
        inferenceModel: modelCrypto.encryptModelApiKey({
          provider: 'deepseek',
          model: 'deepseek-chat',
          apiKey: 'sk-creator-encrypted-key',
        }),
      },
    };
    const creatorCreds = tpl.resolveModelCredentials(sponsoredConfig, {}, { storage_tier: 'byodb' });
    expect(creatorCreds.apiKey).toBe('sk-creator-encrypted-key');
    expect(creatorCreds.isCreatorSponsored).toBe(true);

    const withConsumerByok = tpl.resolveModelCredentials(
      sponsoredConfig,
      { consumerApiKey: 'sk-user-own-key', consumerModel: 'deepseek-chat', consumerProvider: 'deepseek' },
      { storage_tier: 'render_community' }
    );
    expect(withConsumerByok.apiKey).toBe('sk-user-own-key');
    expect(withConsumerByok.isCreatorSponsored).toBe(false);
  });

  test('Estrategias Multi-Formato (STIX JSON, USLM XML) y SmartMassiveCurationStrategy extraen conceptos determinísticos y detectan duplicados', async () => {
    const stixSample = JSON.stringify({
      type: 'bundle',
      objects: [
        {
          id: 'attack-pattern--1',
          type: 'attack-pattern',
          name: 'Command and Scripting Interpreter',
          description: 'Adversaries may abuse command and script interpreters to execute commands.',
          external_references: [{ source_name: 'mitre-attack', external_id: 'T1059' }],
          kill_chain_phases: [{ phase_name: 'execution' }],
        },
      ],
    });

    const stixRes = await multiFormatStrategyRegistry.extractFromSource({
      fileName: 'enterprise-attack.json',
      sourceId: 'src-stix',
      content: stixSample,
    });
    expect(stixRes.units).toHaveLength(1);
    expect(stixRes.units[0].concepts.some((c) => c.name.includes('T1059'))).toBe(true);

    const xmlSample = `<?xml version="1.0"?>
      <uscDoc><section identifier="/us/usc/t18/s1030">
        <heading>Fraud and related activity in connection with computers</heading>
        <content>Whoever intentionally accesses a computer without authorization or exceeds authorized access, and thereby obtains information from any protected computer, shall be punished under this title.</content>
      </section></uscDoc>`;

    const xmlRes = await multiFormatStrategyRegistry.extractFromSource({
      fileName: 'usc18.xml',
      sourceId: 'src-usc18',
      content: xmlSample,
    });
    expect(xmlRes.units.length).toBeGreaterThanOrEqual(1);
    expect(xmlRes.units[0].concepts.some((c) => c.name.includes('18 U.S.C. § 1030'))).toBe(true);

    const analysis = smartMassiveCurationStrategy.analyzeSources([
      { fileName: 'enterprise-attack.json', content: stixSample },
      { fileName: 'enterprise-attack.json.1', content: stixSample },
    ]);
    expect(analysis.isMassive).toBe(true);
    expect(analysis.duplicateFiles).toContain('enterprise-attack.json.1');

    const detConcept = await hybridConceptExtractionStrategy.extractConcepts(
      { chunkId: 'c1', content: 'Mitigar CVE-2026-61500 asociada a CWE-338 mediante control AC-2 de NIST SP 800-53.' },
      { enableLlm: false }
    );
    expect(detConcept.concepts.map((c) => c.type)).toEqual(
      expect.arrayContaining(['Vulnerabilidad_CVE', 'Debilidad_CWE', 'Control_NIST_800_53'])
    );
  });
});
