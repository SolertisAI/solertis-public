'use strict';

/**
 * Suite de pruebas para el cierre de DT2:
 * - Envelope Encryption sobre Supabase Vault KMS (`KeyVaultService` + `CryptoService`)
 * - Rotación de claves por lotes (`KeyRotationWorker` `v1 -> v2`, JSONB recursivo en `advanced`,
 *   aislamiento de filas huérfanas e idempotencia)
 */

const crypto = require('node:crypto');
const { CryptoService } = require('../lib/crypto');
const { KeyVaultService } = require('../services/security/KeyVaultService');
const { KeyRotationWorker } = require('../services/security/KeyRotationWorker');

describe('DT2 — Supabase Vault KMS Keyring & Automated KeyRotationWorker', () => {
  const keyV1 = crypto.randomBytes(32).toString('hex');
  const keyV2 = crypto.randomBytes(32).toString('hex');

  afterEach(() => {
    CryptoService.clearVaultKeyring();
    delete process.env.ENCRYPTION_KEY_VERSION;
  });

  test('CryptoService resuelve llaves desde el keyring de Vault KMS y ejecuta reEncrypt legacy -> v1 -> v2', () => {
    // Crear un payload legado de 3 partes sin prefijo usando keyV1 directamente
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(keyV1, 'hex'), iv, { authTagLength: 16 });
    const ct = Buffer.concat([cipher.update('secreto-super-sensible', 'utf8'), cipher.final()]);
    const legacyPayload = `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ct.toString('hex')}`;

    expect(CryptoService.extractKeyVersion(legacyPayload)).toBe('legacy');

    CryptoService.setVaultKeyring([
      { key_version: 'v1', hex_key: keyV1, status: 'decrypt_only' },
      { key_version: 'v2', hex_key: keyV2, status: 'active' },
    ]);

    expect(CryptoService.getCurrentKeyVersion()).toBe('v2');
    expect(CryptoService.needsReEncryption(legacyPayload, 'v2')).toBe(true);

    const rotatedV2 = CryptoService.reEncrypt(legacyPayload, 'v2');
    expect(rotatedV2.startsWith('v2:')).toBe(true);
    expect(CryptoService.extractKeyVersion(rotatedV2)).toBe('v2');
    expect(CryptoService.needsReEncryption(rotatedV2, 'v2')).toBe(false);
    expect(CryptoService.decrypt(rotatedV2)).toBe('secreto-super-sensible');
  });

  test('KeyVaultService hace bootstrap de v1 cuando Vault está vacío y registra nuevas versiones DEK', async () => {
    const prevEnvKey = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = keyV1;

    const stored = [];
    const mockSupabase = {
      rpc: jest.fn(async (fn, params) => {
        if (fn === 'vault_load_keyring') {
          return { data: [...stored], error: null };
        }
        if (fn === 'vault_register_dek') {
          for (const item of stored) {
            if (params.p_make_active) item.status = 'decrypt_only';
          }
          stored.push({
            key_version: params.p_key_version,
            version_num: Number(params.p_key_version.slice(1)),
            hex_key: params.p_hex_key,
            status: params.p_make_active ? 'active' : 'decrypt_only',
          });
          return { data: { key_version: params.p_key_version, status: 'active' }, error: null };
        }
        return { data: null, error: null };
      }),
    };

    try {
      const vault = new KeyVaultService({
        supabase: mockSupabase,
        logger: { info: jest.fn(), warn: jest.fn() },
      });

      const boot = await vault.initialize({ bootstrapFromEnv: true });
      expect(boot).toEqual({ loadedCount: 1, activeVersion: 'v1', bootstrapped: true });
      expect(CryptoService.getCurrentKeyVersion()).toBe('v1');

      await vault.registerKeyVersion('v2', { hexKey: keyV2, makeActive: true });
      expect(CryptoService.getCurrentKeyVersion()).toBe('v2');
      expect(CryptoService.getVaultKeyringSnapshot()).toEqual({
        versions: ['v1', 'v2'],
        activeVersion: 'v2',
      });
    } finally {
      if (prevEnvKey === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = prevEnvKey;
    }
  });

  test('KeyRotationWorker rota en lote v1 -> v2 (incluyendo JSONB advanced), respeta dry-run y aísla errores', async () => {
    CryptoService.setVaultKeyring([
      { key_version: 'v1', hex_key: keyV1, status: 'decrypt_only' },
      { key_version: 'v2', hex_key: keyV2, status: 'active' },
    ]);

    const encV1 = (txt) => CryptoService.encrypt(txt, 'v1');
    const db = {
      rag_configs: [
        {
          id: 'cfg-1',
          rag_id: 'rag-1',
          neo4j_password_enc: encV1('neo-pass'),
          pinecone_api_key_enc: null,
          advanced: {
            inferenceModel: { provider: 'openai', api_key_enc: encV1('sk-inf-1') },
            embeddingModel: { provider: 'gemini', api_key_enc: encV1('ai-emb-1') },
          },
          encryption_key_version: 1,
        },
        {
          id: 'cfg-corrupt',
          rag_id: 'rag-corrupt',
          neo4j_password_enc: '00000000000000000000000000000000:11111111111111111111111111111111:deadbeef',
          pinecone_api_key_enc: null,
          advanced: {},
          encryption_key_version: 1,
        },
      ],
      rag_evaluation_models: [{ id: 'ev-1', api_key_enc: encV1('sk-eval') }],
      sql_source_configs: [{ id: 'sql-1', connection_string_enc: encV1('postgresql://u:p@h:5432/db') }],
      tools: [{ id: 'tool-1', headers_enc: encV1('{"Authorization":"Bearer xyz"}') }],
      consumer_api_keys: [{ id: 'ak-1', provider_api_key_encrypted: encV1('sk-byok') }],
      observation_records: [
        { id: 'obs-1', payload: encV1('{"q":"hola"}') },
        { id: 'obs-plain-json', payload: { q: 'legacy-object' } },
      ],
    };

    const updates = [];
    const makeTableMock = (table) => ({
      select: () => {
        const builder = {
          not: () => builder,
          order: () => builder,
          range: async (from, to) => ({
            data: (db[table] || []).slice(from, to + 1),
            error: null,
          }),
        };
        return builder;
      },
      update: (patch) => ({
        eq: async (_col, id) => {
          updates.push({ table, id, patch });
          const idx = db[table].findIndex((r) => r.id === id);
          if (idx >= 0) db[table][idx] = { ...db[table][idx], ...patch };
          return { error: null };
        },
      }),
    });

    const auditRecord = jest.fn().mockResolvedValue(undefined);
    const worker = new KeyRotationWorker({
      supabase: { from: makeTableMock },
      crypto: CryptoService,
      auditLogService: { record: auditRecord },
    });

    // 1. Dry-run no escribe nada
    const dry = await worker.rotateAll({ targetVersion: 'v2', commit: false });
    expect(dry.totalNeedsRotation).toBe(6);
    expect(dry.totalUpdated).toBe(0);
    expect(dry.totalErrors).toBe(1);
    expect(updates).toHaveLength(0);

    // 2. Commit re-encripta las 6 filas válidas a v2 y registra auditoría
    const committed = await worker.rotateAll({ targetVersion: 'v2', commit: true, actorUserId: 'admin-1' });
    expect(committed.totalNeedsRotation).toBe(6);
    expect(committed.totalUpdated).toBe(6);
    expect(committed.totalErrors).toBe(1);
    expect(auditRecord).toHaveBeenCalledTimes(1);

    expect(db.rag_configs[0].neo4j_password_enc.startsWith('v2:')).toBe(true);
    expect(db.rag_configs[0].encryption_key_version).toBe(2);
    expect(db.rag_configs[0].advanced.inferenceModel.api_key_enc.startsWith('v2:')).toBe(true);
    expect(CryptoService.decrypt(db.rag_configs[0].advanced.inferenceModel.api_key_enc)).toBe('sk-inf-1');
    expect(CryptoService.decrypt(db.tools[0].headers_enc)).toBe('{"Authorization":"Bearer xyz"}');

    // 3. Segunda corrida es 100% idempotente (0 pendientes entre las filas válidas)
    const rerun = await worker.rotateAll({ targetVersion: 'v2', commit: false });
    expect(rerun.totalNeedsRotation).toBe(0);
  });
});
