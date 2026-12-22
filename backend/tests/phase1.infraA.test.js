/**
 * @file phase1.infraA.test.js
 * @description Pruebas unitarias e integración para Fase 1 (Parte A):
 *   - RedisCache (get/setEx/del/invalidatePrefix/checkAndSetDedupKey/incrementWindow + TTL + Redis mock)
 *   - AuthMiddleware (requireAuth, optionalAuth) & OwnershipMiddleware (verifyOwnership, requireOwnership)
 *   - AdminAuthProxy (JWT RBAC allow/deny, AUDITOR bloqueado en escritura, MFA AAL2/TOTP, fallback x-admin-password)
 *   - AuditLogService (logEvent posicional, log legacy, alerta en fallo DB sin silenciar, modo strict)
 *   - CryptoService (encrypt/decrypt con versionado, compatibilidad legacy 3-partes, hashSha256, generateSecureToken)
 */

'use strict';

process.env.NODE_ENV = 'test';

const nodeCrypto = require('crypto');

// Mock de logger para verificar alertas estructuradas sin abrir worker threads de pino-transport
jest.mock('../lib/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

// Mock de Supabase en memoria
jest.mock('../lib/supabase', () => {
    const mockDb = {
        admin_roles: [],
        rag_nodes: [],
        mcp_nodes: [],
        rag_scripts: [],
        discussions: [],
        audit_logs: [],
    };

    let forceInsertError = null;
    let forceInsertThrow = null;

    class MockQueryBuilder {
        constructor(tableName) {
            this.tableName = tableName;
            this.filters = [];
            this.insertData = null;
            this.isSingle = false;
            this.isMaybeSingle = false;
        }

        select() { return this; }
        eq(field, value) {
            this.filters.push({ field, value });
            return this;
        }
        single() {
            this.isSingle = true;
            return this;
        }
        maybeSingle() {
            this.isMaybeSingle = true;
            return this;
        }
        insert(data) {
            this.insertData = data;
            return this;
        }

        async then(resolve, reject) {
            try {
                if (!mockDb[this.tableName]) {
                    mockDb[this.tableName] = [];
                }
                const table = mockDb[this.tableName];

                if (this.insertData !== null) {
                    if (this.tableName === 'audit_logs' && forceInsertThrow) {
                        throw forceInsertThrow;
                    }
                    if (this.tableName === 'audit_logs' && forceInsertError) {
                        return resolve({ data: null, error: forceInsertError });
                    }
                    const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
                    const inserted = items.map((item, idx) => {
                        const row = { id: item.id || `row-${idx}`, ...item };
                        table.push(row);
                        return row;
                    });
                    return resolve({
                        data: Array.isArray(this.insertData) ? inserted : inserted[0],
                        error: null,
                    });
                }

                const filtered = table.filter((row) =>
                    this.filters.every((f) => row[f.field] === f.value)
                );

                if (this.isMaybeSingle) {
                    return resolve({ data: filtered[0] || null, error: null });
                }
                if (this.isSingle) {
                    if (!filtered[0]) {
                        return resolve({ data: null, error: { code: 'PGRST116', message: 'No rows found' } });
                    }
                    return resolve({ data: filtered[0], error: null });
                }
                return resolve({ data: filtered, error: null });
            } catch (err) {
                return reject(err);
            }
        }
    }

    return {
        auth: {
            getUser: jest.fn(),
        },
        from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
        __mockDb: mockDb,
        __setAuditInsertError: (err) => { forceInsertError = err; },
        __setAuditInsertThrow: (err) => { forceInsertThrow = err; },
    };
});

const logger = require('../lib/logger');
const supabase = require('../lib/supabase');
const { RedisCache, redisCache } = require('../lib/redisCache');
const authorize = require('../middleware/authorize');
const verifyOwnership = require('../middleware/verifyOwnership');
const { AdminAuthProxy } = require('../proxies/AdminAuthProxy');
const AuditLogService = require('../services/AuditLogService');
const {
    encrypt,
    decrypt,
    hashSha256,
    generateSecureToken,
    getCurrentKeyVersion,
    CryptoService,
} = require('../lib/crypto');

const makeJwt = (payload) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${header}.${body}.signature`;
};

const makeRes = () => {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
};

beforeEach(() => {
    jest.clearAllMocks();
    redisCache.clear();
    supabase.__mockDb.admin_roles = [];
    supabase.__mockDb.rag_nodes = [];
    supabase.__mockDb.mcp_nodes = [];
    supabase.__mockDb.rag_scripts = [];
    supabase.__mockDb.discussions = [];
    supabase.__mockDb.audit_logs = [];
    supabase.__setAuditInsertError(null);
    supabase.__setAuditInsertThrow(null);
    process.env.ADMIN_PANEL_PASSWORD = 'legacy-admin-secret';
    delete process.env.ADMIN_PASSWORD;
    delete process.env.ENCRYPTION_KEY_VERSION;
});

afterAll(async () => {
    await redisCache.disconnect();
});

// ============================================================================
// 1. RedisCache
// ============================================================================
describe('Phase 1A — RedisCache', () => {
    it('soporta setEx / get / del preservando objetos, strings y números', async () => {
        await redisCache.setEx('catalog:top', 60, { items: [1, 2, 3], total: 3 });
        await redisCache.setEx('str:key', 60, 'hello-solertis');
        await redisCache.setEx('num:key', 60, 42);

        expect(await redisCache.get('catalog:top')).toEqual({ items: [1, 2, 3], total: 3 });
        expect(await redisCache.get('str:key')).toBe('hello-solertis');
        expect(await redisCache.get('num:key')).toBe(42);
        expect(await redisCache.get('missing:key')).toBeNull();

        const deleted = await redisCache.del('str:key');
        expect(deleted).toBe(1);
        expect(await redisCache.get('str:key')).toBeNull();
    });

    it('expira claves al superarse el TTL', async () => {
        const baseNow = 1_700_000_000_000;
        const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);

        try {
            await redisCache.setEx('ephemeral:key', 10, { ok: true });
            expect(await redisCache.get('ephemeral:key')).toEqual({ ok: true });

            // Avanza 10.001 segundos
            nowSpy.mockReturnValue(baseNow + 10_001);
            expect(await redisCache.get('ephemeral:key')).toBeNull();
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('invalida únicamente claves con el prefijo indicado (invalidatePrefix)', async () => {
        await redisCache.setEx('catalog:rags:p1', 60, [1]);
        await redisCache.setEx('catalog:rags:p2', 60, [2]);
        await redisCache.setEx('apikey:hash123', 60, { active: true });

        const removed = await redisCache.invalidatePrefix('catalog:rags:');
        expect(removed).toBe(2);
        expect(await redisCache.get('catalog:rags:p1')).toBeNull();
        expect(await redisCache.get('catalog:rags:p2')).toBeNull();
        expect(await redisCache.get('apikey:hash123')).toEqual({ active: true });
    });

    it('deduplica atómicamente con checkAndSetDedupKey y vuelve a permitir tras expirar TTL', async () => {
        const baseNow = 1_700_000_000_000;
        const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);

        try {
            expect(await redisCache.checkAndSetDedupKey('feedback:u1:rag1', 30)).toBe(true);
            expect(await redisCache.checkAndSetDedupKey('feedback:u1:rag1', 30)).toBe(false);

            nowSpy.mockReturnValue(baseNow + 31_000);
            expect(await redisCache.checkAndSetDedupKey('feedback:u1:rag1', 30)).toBe(true);
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('incrementa contador de ventana fija con incrementWindow y reinicia tras vencer', async () => {
        const baseNow = 1_700_000_000_000;
        const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);

        try {
            expect(await redisCache.incrementWindow('rpm:key1', 60)).toBe(1);
            expect(await redisCache.incrementWindow('rpm:key1', 60)).toBe(2);
            expect(await redisCache.incrementWindow('rpm:key1', 60)).toBe(3);

            nowSpy.mockReturnValue(baseNow + 61_000);
            expect(await redisCache.incrementWindow('rpm:key1', 60)).toBe(1);
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('delega en cliente Redis inyectado (SCAN + UNLINK, SET NX EX) y hace fallback si Redis falla', async () => {
        const mockClient = {
            status: 'ready',
            get: jest.fn().mockResolvedValue(JSON.stringify({ cached: true })),
            setex: jest.fn().mockResolvedValue('OK'),
            set: jest.fn().mockResolvedValueOnce('OK').mockResolvedValueOnce(null),
            del: jest.fn().mockResolvedValue(1),
            scan: jest.fn().mockResolvedValue(['0', ['pref:a', 'pref:b']]),
            unlink: jest.fn().mockResolvedValue(2),
            incr: jest.fn().mockResolvedValue(1),
            expire: jest.fn().mockResolvedValue(1),
            quit: jest.fn().mockResolvedValue('OK'),
        };

        const cache = new RedisCache({ client: mockClient });
        expect(await cache.get('k1')).toEqual({ cached: true });
        await cache.setEx('k1', 120, { a: 1 });
        expect(mockClient.setex).toHaveBeenCalledWith('k1', 120, JSON.stringify({ a: 1 }));
        expect(await cache.checkAndSetDedupKey('dup:1', 60)).toBe(true);
        expect(await cache.checkAndSetDedupKey('dup:1', 60)).toBe(false);
        expect(await cache.invalidatePrefix('pref:')).toBe(2);
        expect(mockClient.scan).toHaveBeenCalledWith('0', 'MATCH', 'pref:*', 'COUNT', 100);
        expect(mockClient.unlink).toHaveBeenCalledWith('pref:a', 'pref:b');
        expect(await cache.incrementWindow('rpm:k', 60)).toBe(1);
        expect(mockClient.expire).toHaveBeenCalledWith('rpm:k', 60);

        // Fallback en memoria si Redis falla en get
        mockClient.get.mockRejectedValueOnce(new Error('ECONNRESET'));
        expect(await cache.get('unknown-in-mem')).toBeNull();
        expect(logger.warn).toHaveBeenCalled();

        await cache.disconnect();
        expect(mockClient.quit).toHaveBeenCalled();
    });
});

// ============================================================================
// 2. authorize() & verifyOwnership() (middlewares canónicos montados en rutas)
// ============================================================================
describe('Phase 1A — authorize() & verifyOwnership()', () => {
    it('authorize() rechaza 401 sin token y adjunta req.user con JWT válido', async () => {
        const mw = authorize();
        const resNoToken = makeRes();
        const nextNoToken = jest.fn();
        await mw({ headers: {} }, resNoToken, nextNoToken);
        expect(nextNoToken).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));

        supabase.auth.getUser.mockResolvedValueOnce({
            data: { user: { id: 'user-1', email: 'u1@solertis.io', user_metadata: { username: 'u1' } } },
            error: null,
        });
        const reqValid = { headers: { authorization: 'Bearer valid-jwt' } };
        const resValid = makeRes();
        const nextValid = jest.fn();
        await mw(reqValid, resValid, nextValid);
        expect(nextValid).toHaveBeenCalledWith();
        expect(reqValid.user).toEqual(expect.objectContaining({ id: 'user-1', email: 'u1@solertis.io' }));
    });

    it('verifyOwnership({ paramName }) adjunta req.ragOwnership al propietario y bloquea 403/404', async () => {
        supabase.__mockDb.rag_nodes.push({ id: 'rag-1', creator_id: 'owner-1' });
        const mw = verifyOwnership({ paramName: 'id' });

        // Propietario válido -> adjunta req.ragOwnership
        const reqOk = { params: { id: 'rag-1' }, user: { id: 'owner-1' } };
        const resOk = makeRes();
        const nextOk = jest.fn();
        await mw(reqOk, resOk, nextOk);
        expect(nextOk).toHaveBeenCalledWith();
        expect(reqOk.ragOwnership).toMatchObject({ ragId: 'rag-1', userId: 'owner-1' });

        // Tercero no propietario -> 403
        const reqDenied = { params: { id: 'rag-1' }, user: { id: 'intruder' } };
        const resDenied = makeRes();
        const nextDenied = jest.fn();
        await mw(reqDenied, resDenied, nextDenied);
        expect(nextDenied).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));

        // RAG inexistente -> 404
        const reqMissing = { params: { id: 'rag-999' }, user: { id: 'owner-1' } };
        const resMissing = makeRes();
        const nextMissing = jest.fn();
        await mw(reqMissing, resMissing, nextMissing);
        expect(nextMissing).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));
    });
});

// ============================================================================
// 3. AdminAuthProxy
// ============================================================================
describe('Phase 1A — AdminAuthProxy', () => {
    it('permite acceso con JWT RBAC autorizado cuando mfa_required es false', async () => {
        const token = makeJwt({ sub: 'admin-fin', aal: 'aal1' });
        supabase.auth.getUser.mockResolvedValueOnce({
            data: { user: { id: 'admin-fin', email: 'fin@solertis.io' } },
            error: null,
        });
        supabase.__mockDb.admin_roles.push({
            user_id: 'admin-fin',
            role: 'FINANCE',
            mfa_required: false,
            is_active: true,
        });

        const mw = AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE']);
        const req = { headers: { authorization: `Bearer ${token}` } };
        const res = makeRes();
        const next = jest.fn();

        await mw(req, res, next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(req.adminAuthMethod).toBe('jwt_rbac');
        expect(req.adminUser).toEqual({
            id: 'admin-fin',
            email: 'fin@solertis.io',
            role: 'FINANCE',
            mfa_required: false,
            mfa_verified: false,
        });
    });

    it('bloquea con 403 al rol AUDITOR en una ruta de escritura (SUPER_ADMIN/FINANCE)', async () => {
        const token = makeJwt({ sub: 'admin-aud', aal: 'aal2' });
        supabase.auth.getUser.mockResolvedValueOnce({
            data: { user: { id: 'admin-aud', email: 'auditor@solertis.io' } },
            error: null,
        });
        supabase.__mockDb.admin_roles.push({
            user_id: 'admin-aud',
            role: 'AUDITOR',
            mfa_required: true,
            is_active: true,
        });

        const mw = AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE']);
        const req = { headers: { authorization: `Bearer ${token}` } };
        const res = makeRes();
        const next = jest.fn();

        await mw(req, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ code: 'INSUFFICIENT_ADMIN_ROLE', currentRole: 'AUDITOR' })
        );
    });

    it('exige AAL2/MFA cuando mfa_required es true y responde 403 MFA_REQUIRED si falta', async () => {
        const tokenAal1 = makeJwt({ sub: 'admin-mfa', aal: 'aal1', amr: [{ method: 'password' }] });
        supabase.auth.getUser.mockResolvedValueOnce({
            data: { user: { id: 'admin-mfa', email: 'mfa@solertis.io' } },
            error: null,
        });
        supabase.__mockDb.admin_roles.push({
            user_id: 'admin-mfa',
            role: 'SUPER_ADMIN',
            mfa_required: true,
            is_active: true,
        });

        const mw = AdminAuthProxy.requireAdminRole(['SUPER_ADMIN']);
        const req1 = { headers: { authorization: `Bearer ${tokenAal1}` } };
        const res1 = makeRes();
        const next1 = jest.fn();

        await mw(req1, res1, next1);
        expect(next1).not.toHaveBeenCalled();
        expect(res1.status).toHaveBeenCalledWith(403);
        expect(res1.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'MFA_REQUIRED' }));

        // Ahora con JWT AAL2 -> permitido
        const tokenAal2 = makeJwt({ sub: 'admin-mfa', aal: 'aal2', amr: [{ method: 'totp' }] });
        supabase.auth.getUser.mockResolvedValueOnce({
            data: { user: { id: 'admin-mfa', email: 'mfa@solertis.io' } },
            error: null,
        });

        const req2 = { headers: { authorization: `Bearer ${tokenAal2}` } };
        const res2 = makeRes();
        const next2 = jest.fn();

        await mw(req2, res2, next2);
        expect(next2).toHaveBeenCalledTimes(1);
        expect(req2.adminUser.mfa_verified).toBe(true);
    });

    it('rechaza header x-admin-password retirado en Fase 7 (requiere Bearer JWT)', async () => {
        const mw = AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE']);
        const req = { headers: { 'x-admin-password': 'legacy-admin-secret' } };
        const res = makeRes();
        const next = jest.fn();

        await mw(req, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'ADMIN_AUTH_REQUIRED' }));
    });
});

// ============================================================================
// 4. AuditLogService
// ============================================================================
describe('Phase 1A — AuditLogService', () => {
    it('persiste con logEvent(userId, action, resourceId, ipAddress, metadata) y retorna { ok: true }', async () => {
        const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const res = await AuditLogService.logEvent(
                'admin-1',
                'UPDATE_TREASURY',
                'treasury-1',
                '10.0.0.1',
                { cash_balance_cents: 50000 }
            );

            expect(res.ok).toBe(true);
            expect(supabase.__mockDb.audit_logs).toHaveLength(1);
            expect(supabase.__mockDb.audit_logs[0]).toMatchObject({
                user_id: 'admin-1',
                action: 'UPDATE_TREASURY',
                resource_id: 'treasury-1',
                ip_address: '10.0.0.1',
                metadata: { cash_balance_cents: 50000 },
            });
        } finally {
            consoleSpy.mockRestore();
        }
    });

    it('no silencia errores de BD: registra logger.error y retorna { ok: false, error } (y lanza si strict: true)', async () => {
        const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const dbErr = { code: '42501', message: 'permission denied for table audit_logs' };
            supabase.__setAuditInsertError(dbErr);

            const res = await AuditLogService.logEvent('admin-1', 'DELETE_USER', 'u-99', '1.2.3.4', {});
            expect(res.ok).toBe(false);
            expect(res.error).toEqual(dbErr);
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    alert: 'AUDIT_LOG_PERSISTENCE_FAILURE',
                    action: 'DELETE_USER',
                }),
                expect.any(String)
            );

            logger.error.mockClear();
            await expect(
                AuditLogService.logEvent('admin-1', 'DELETE_USER', 'u-99', '1.2.3.4', {}, { strict: true })
            ).rejects.toThrow('permission denied');
            expect(logger.error).toHaveBeenCalledTimes(1);
        } finally {
            consoleSpy.mockRestore();
        }
    });
});

// ============================================================================
// 5. CryptoService (lib/crypto.js)
// ============================================================================
describe('Phase 1A — CryptoService (lib/crypto.js)', () => {
    it('cifra y descifra con versionado (v1:iv:tag:ct) y soporta rotación a v2', () => {
        expect(getCurrentKeyVersion()).toBe('v1');

        const secret = 'sk-solertis-super-secret-api-key';
        const encV1 = encrypt(secret);
        expect(encV1.startsWith('v1:')).toBe(true);
        expect(encV1.split(':')).toHaveLength(4);
        expect(decrypt(encV1)).toBe(secret);

        const encV2 = CryptoService.encrypt(secret, 'v2');
        expect(encV2.startsWith('v2:')).toBe(true);
        expect(encV2).not.toBe(encV1);
        expect(CryptoService.decrypt(encV2)).toBe(secret);
    });

    it('mantiene compatibilidad hacia atrás descifrando payloads legacy de 3 partes (iv:tag:ct)', () => {
        const key = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
        const iv = nodeCrypto.randomBytes(16);
        const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
        let ct = cipher.update('legacy-tool-header-token', 'utf8', 'hex');
        ct += cipher.final('hex');
        const tag = cipher.getAuthTag();
        const legacyPayload = `${iv.toString('hex')}:${tag.toString('hex')}:${ct}`;

        expect(decrypt(legacyPayload)).toBe('legacy-tool-header-token');
    });

    it('detecta manipulación de ciphertext y expone hashSha256 + generateSecureToken', () => {
        const enc = encrypt('sensitive-value');
        const parts = enc.split(':');
        parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('00') ? 'ff' : '00');
        expect(() => decrypt(parts.join(':'))).toThrow();

        const hash1 = hashSha256('solertis-api-key');
        const hash2 = CryptoService.hashSha256('solertis-api-key');
        expect(hash1).toBe(hash2);
        expect(hash1).toMatch(/^[a-f0-9]{64}$/);

        const tok1 = generateSecureToken(32);
        const tok2 = CryptoService.generateSecureToken(32);
        expect(tok1).toMatch(/^[a-f0-9]{64}$/);
        expect(tok2).toMatch(/^[a-f0-9]{64}$/);
        expect(tok1).not.toBe(tok2);
        expect(generateSecureToken(16)).toMatch(/^[a-f0-9]{32}$/);
        expect(() => generateSecureToken(0)).toThrow();
    });
});
