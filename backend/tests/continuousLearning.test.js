'use strict';

/**
 * Tests del Módulo de Adquisición de Aprendizaje Continuo (capas puras).
 *
 * Cubre:
 *  - Señales S1–S11 (extracción + pesos de fiabilidad)
 *  - Tabla de decisión benchmark × UX (D3) + quórum K
 *  - Histéresis de votos MCP
 *  - Embudo de captura F1/F5 + dedup + prioridad
 *  - Idempotencia de atomic_expansion_reward + RLS (verificación estática de la migración)
 *  - Intervalo de confianza Wilson
 */

const fs = require('fs');
const path = require('path');

const SignalExtractionService = require('../services/SignalExtractionService');
const UtilityLedgerService = require('../services/UtilityLedgerService');
const McpVoteService = require('../services/McpVoteService');
const CaptureFunnelService = require('../services/CaptureFunnelService');
const ObservationRecorderService = require('../services/ObservationRecorderService');
const UtilityConfigService = require('../services/UtilityConfigService');
const { wilsonLowerBound } = require('../lib/wilson');

describe('Continuous Learning — señales S1–S11', () => {
    test('SIGNAL_WEIGHTS cubre S1–S11 con los pesos del plan', () => {
        const w = SignalExtractionService.SIGNAL_WEIGHTS;
        for (const k of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11']) {
            expect(w[k]).toBeDefined();
        }
        expect(w.S1.weight).toBe(0.10);
        expect(w.S2.weight).toBe(0.30);
        expect(w.S3.weight).toBe(0.60);
        expect(w.S4.weight).toBe(0.80);
        expect(w.S5.weight).toBe(0.85);
        expect(w.S6.weight).toBe(0.50);
        expect(w.S7.weight).toBe(0.60);
        expect(w.S8.weight).toBe(0.20);
        expect(w.S9.weight).toBe(1.00);
        expect(w.S10.weight).toBe(0.50);
        expect(w.S11.weight).toBe(0.40);
    });

    test('extractFromObservation emite S1/S2 por contexto y S3 por solapamiento', () => {
        const observation = {
            id: 'obs-1',
            rag_id: 'rag-1',
            user_id: 'u-1',
            payload: {
                message: 'hola',
                answer: 'el token alpha beta gamma es relevante',
                contexts: [
                    { id: 'c1', text: 'alpha beta gamma delta' },
                    { id: 'c2', text: 'completamente distinto' },
                ],
                metadata: {},
            },
        };

        const signals = SignalExtractionService.extractFromObservation(observation);
        const keys = new Set(signals.map((s) => s.signal_key));

        expect(signals.filter((s) => s.signal_key === 'S1')).toHaveLength(2); // 2 contexts
        expect(signals.filter((s) => s.signal_key === 'S2')).toHaveLength(2); // default retained
        expect(signals.some((s) => s.signal_key === 'S3' && s.item_id === 'c1')).toBe(true);
        expect(signals.some((s) => s.signal_key === 'S3' && s.item_id === 'c2')).toBe(false);
    });

    test('extractFromObservation emite S4 por citación y S6/S7/S8 por flags', () => {
        const observation = {
            id: 'obs-2',
            rag_id: 'rag-1',
            user_id: null,
            payload: {
                answer: 'ver [c9] y data_id: "c10"',
                contexts: [],
                metadata: { reprompted: true, corrected: true, aborted: true },
            },
        };

        const signals = SignalExtractionService.extractFromObservation(observation);
        expect(signals.filter((s) => s.signal_key === 'S4' && s.item_id === 'c9')).toHaveLength(1);
        expect(signals.filter((s) => s.signal_key === 'S4' && s.item_id === 'c10')).toHaveLength(1);
        expect(signals.some((s) => s.signal_key === 'S6' && s.polarity === 'negative')).toBe(true);
        expect(signals.some((s) => s.signal_key === 'S7')).toBe(true);
        expect(signals.some((s) => s.signal_key === 'S8')).toBe(true);
    });
});

describe('Continuous Learning — tabla de decisión benchmark × UX', () => {
    const config = UtilityConfigService.mergeDefaults({ utilityQuorumK: 3 });

    test('benchmark-useful → protected (jamás podar)', () => {
        const d = UtilityLedgerService.decideForEntry(
            { benchmark_state: 'benchmark-useful', pos_users: 0, neg_users: 0 }, config, {}
        );
        expect(d.action).toBe('protected');
    });

    test('benchmark-rejected → prune (precedencia del benchmark)', () => {
        const d = UtilityLedgerService.decideForEntry(
            { benchmark_state: 'benchmark-rejected', pos_users: 10, neg_users: 0 }, config, {}
        );
        expect(d.action).toBe('prune');
    });

    test('untested + positivo corroborado → consolidate', () => {
        const d = UtilityLedgerService.decideForEntry(
            { benchmark_state: 'untested', pos_users: 3, neg_users: 0 }, config, {}
        );
        expect(d.action).toBe('consolidate');
    });

    test('untested + negativo corroborado → prune', () => {
        const d = UtilityLedgerService.decideForEntry(
            { benchmark_state: 'untested', pos_users: 0, neg_users: 3 }, config, {}
        );
        expect(d.action).toBe('prune');
    });

    test('untested + débil/mixto → hold', () => {
        const d = UtilityLedgerService.decideForEntry(
            { benchmark_state: 'untested', pos_users: 1, neg_users: 1 }, config, {}
        );
        expect(d.action).toBe('hold');
    });

    test('isCorroborated: K usuarios o 1 confiable + juez', () => {
        expect(UtilityLedgerService.isCorroborated(3, false, 3)).toBe(true);
        expect(UtilityLedgerService.isCorroborated(1, true, 3)).toBe(true);
        expect(UtilityLedgerService.isCorroborated(2, false, 3)).toBe(false);
    });
});

describe('Continuous Learning — histéresis de votos MCP', () => {
    const { ImplicitScoringStrategy } = require('../services/mcp/McpScoringStrategies');
    const scoring = new ImplicitScoringStrategy();

    test('evaluateVerdict: <3 usos → null (neutral, sin fila)', () => {
        expect(scoring.evaluateVerdict({ total: 2, success: 2, fail: 0, empty: 0 }, 3)).toBeNull();
    });

    test('evaluateVerdict: ≥3 usos exitosos no-vacíos → like', () => {
        expect(scoring.evaluateVerdict({ total: 3, success: 3, fail: 0, empty: 0 }, 3)).toBe('like');
    });

    test('evaluateVerdict: mayoría de fallos → dislike', () => {
        expect(scoring.evaluateVerdict({ total: 4, success: 1, fail: 3, empty: 0 }, 3)).toBe('dislike');
    });

    test('shouldFlip: primer voto → true; mismo veredicto → false', () => {
        expect(scoring.shouldFlip('like', null, {}, 2)).toBe(true);
        expect(scoring.shouldFlip('like', 'like', {}, 2)).toBe(false);
    });

    test('shouldFlip: histéresis exige ≥2 ventanas consecutivas en sentido contrario', () => {
        // Sin ventanas previas en el sentido contrario → solo la ventana actual (1 < 2) → no voltea.
        expect(scoring.shouldFlip('dislike', 'like', {}, 2)).toBe(false);

        // Una ventana previa en el sentido contrario + la actual = 2 consecutivas → voltea.
        const oneOpposite = { '2026-01-02': { verdict: 'dislike' } };
        expect(scoring.shouldFlip('dislike', 'like', oneOpposite, 2)).toBe(true);

        const twoOpposite = {
            '2026-01-01': { verdict: 'dislike' },
            '2026-01-02': { verdict: 'dislike' },
        };
        expect(scoring.shouldFlip('dislike', 'like', twoOpposite, 2)).toBe(true);
    });
});

describe('Continuous Learning — embudo F1–F7', () => {
    test('F1: payload no trivial', () => {
        expect(CaptureFunnelService.isNonTrivialPayload(null)).toBe(false);
        expect(CaptureFunnelService.isNonTrivialPayload('corto')).toBe(false);
        expect(CaptureFunnelService.isNonTrivialPayload('a'.repeat(50))).toBe(true);
    });

    test('F5: detección de PII/credenciales', () => {
        expect(CaptureFunnelService.containsPiiOrCredentials('contacto: foo@bar.com')).toBe(true);
        expect(CaptureFunnelService.containsPiiOrCredentials('token sk-abcdefghijklmnopqrstuvwxyz123456')).toBe(true);
        expect(CaptureFunnelService.containsPiiOrCredentials('123-45-6789')).toBe(true);
        expect(CaptureFunnelService.containsPiiOrCredentials('el grafo usa nodos :Dato')).toBe(false);
    });

    test('dedup: hash determinístico y normalizado', () => {
        const a = CaptureFunnelService.dedupHash('rag-1', 'El  Dato   es Útil');
        const b = CaptureFunnelService.dedupHash('rag-1', 'el dato es útil');
        expect(a).toBe(b);
        expect(CaptureFunnelService.dedupHash('rag-1', 'x')).not.toBe(CaptureFunnelService.dedupHash('rag-2', 'x'));
    });

    test('F6/F7: prioridad por repetición y seguimiento', () => {
        expect(CaptureFunnelService.computePriority({ repeatCount: 3, followUp: true })).toBe(5);
        expect(CaptureFunnelService.computePriority({})).toBe(0);
    });
});

describe('Continuous Learning — observación y configuración', () => {
    test('buildObservationRecord construye el payload persistible', () => {
        const record = ObservationRecorderService.buildObservationRecord(
            { answer: 'respuesta', context: [{ id: 'c1', text: 'texto' }] },
            { entryPoint: 'chat_web', userId: 'u-1', sessionId: 's-1', message: 'hola' },
            'rag-1'
        );
        expect(record.rag_id).toBe('rag-1');
        expect(record.entry_point).toBe('chat_web');
        expect(record.payload.contexts[0]).toEqual({ id: 'c1', text: 'texto' });
        expect(record.session_id).toBe('s-1');
    });

    test('mergeDefaults + sanitizeConfig solo exponen claves permitidas', () => {
        const merged = UtilityConfigService.mergeDefaults({ utilityQuorumK: 7, autoCaptureEnabled: true });
        expect(merged.utilityQuorumK).toBe(7);
        expect(merged.autoCaptureEnabled).toBe(true);
        expect(merged.utilityJudgeEnabled).toBe(true); // default

        const sanitized = UtilityConfigService.sanitizeConfig({ ...merged, apiKey: 'SECRETO', neo4jPassword: 'x' });
        expect(sanitized.apiKey).toBeUndefined();
        expect(sanitized.neo4jPassword).toBeUndefined();
        expect(Object.keys(sanitized).sort()).toEqual(Object.keys(UtilityConfigService.DEFAULT_CONFIG).sort());
    });
});

describe('Continuous Learning — Wilson (conteos honestos)', () => {
    test('3/3 rankea por debajo de 300/300', () => {
        expect(wilsonLowerBound(3, 0)).toBeLessThan(wilsonLowerBound(300, 0));
    });
    test('sin votos → 0', () => {
        expect(wilsonLowerBound(0, 0)).toBe(0);
    });
});

describe('Continuous Learning — verificación estática de la migración', () => {
    const readSql = (name) => fs.readFileSync(
        path.join(__dirname, '..', '..', 'supabase', 'migrations_legacy', name), 'utf8'
    );

    test('atomic_expansion_reward es idempotente (FOR UPDATE + unique_violation + índice parcial)', () => {
        const sql = readSql('add_continuous_learning_rpcs.sql');
        expect(sql).toContain('atomic_expansion_reward');
        expect(sql).toContain('FOR UPDATE');
        expect(sql).toContain('unique_violation');
        expect(sql).toContain("WHERE type = 'expansion_reward' AND reference_id IS NOT NULL");
    });

    test('RLS: mcp_votes «usuario ve su propio voto» y observaciones sin SELECT de app', () => {
        const tables = readSql('add_continuous_learning_tables.sql');
        expect(tables).toContain('usuario_ve_su_voto');
        expect(tables).toContain('ENABLE ROW LEVEL SECURITY');
        expect(tables).toContain("(SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid())");
    });
});
