'use strict';

/**
 * @file CommunityQuotaAndHardCapGuard.js
 * @description Control de Cuotas por Usuario (Free Tier) y Freno de Mano Global (Hard Cap 85–90%
 *   + Waitlist) para la instancia compartida `render_community` (§4 del Plan):
 *
 *   1. Cuota por Usuario (`render_community`):
 *      - Máximo `60 MB` de datos fuente acumulados (`MAX_USER_COMMUNITY_BYTES`).
 *      - Máximo `25.000` nodos/chunks acumulados (`MAX_USER_COMMUNITY_NODES`).
 *      - Máximo `3` RAGs comunitarios gratuitos por cuenta (`MAX_USER_COMMUNITY_RAGS`).
 *   2. Freno de Mano Global (`HARD_CAP_RATIO = 0.85`):
 *      - Si `global_bytes >= 85%` de `COMMUNITY_MAX_BYTES` (default 1.5 GB) o
 *        `global_nodes >= 85%` de `COMMUNITY_MAX_NODES` (default 180.000 nodos),
 *        bloquea automáticamente **nuevas creaciones e ingestas** devolviendo
 *        `status: 503`, `code: 'COMMUNITY_CAPACITY_WAITLIST'` y `waitlistRequired: true`,
 *        **sin afectar jamás las lecturas/consultas de los RAGs ya activos**.
 */

const defaultSupabase = require('../../lib/supabase');
const defaultLogger = require('../../lib/logger');
const { invalidateInferenceContext } = require('../../lib/inferenceContextCache');

const DEFAULT_USER_MAX_BYTES = Number(process.env.USER_COMMUNITY_MAX_BYTES) || 60 * 1024 * 1024; // 60 MB
const DEFAULT_USER_MAX_NODES = Number(process.env.USER_COMMUNITY_MAX_NODES) || 25000;
const DEFAULT_USER_MAX_RAGS = Number(process.env.USER_COMMUNITY_MAX_RAGS) || 3;

const DEFAULT_COMMUNITY_MAX_BYTES = Number(process.env.COMMUNITY_MAX_BYTES) || Math.round(1.5 * 1024 * 1024 * 1024); // 1.5 GB
const DEFAULT_COMMUNITY_MAX_NODES = Number(process.env.COMMUNITY_MAX_NODES) || 180000;

/**
 * Parseo estricto de `COMMUNITY_HARD_CAP_RATIO`: `0.0` (y cualquier valor `>= 0`)
 * es válido. El antiguo `Number(...) || 0.85` trataba `0` como falsy y caía a `0.85`,
 * lo que impedía activar el Freno de Mano instantáneo (`503 Waitlist`) vía env.
 */
function parseHardCapRatio(raw) {
    if (raw === undefined || raw === null || raw === '') return 0.85;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0.85;
}

const DEFAULT_HARD_CAP_RATIO = parseHardCapRatio(process.env.COMMUNITY_HARD_CAP_RATIO);

class CommunityQuotaAndHardCapGuard {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.supabase = deps.supabase || defaultSupabase;
    this.logger = deps.logger || defaultLogger;
    this.userMaxBytes = deps.userMaxBytes || DEFAULT_USER_MAX_BYTES;
    this.userMaxNodes = deps.userMaxNodes || DEFAULT_USER_MAX_NODES;
    this.userMaxRags = deps.userMaxRags || DEFAULT_USER_MAX_RAGS;
    this.communityMaxBytes = deps.communityMaxBytes ?? DEFAULT_COMMUNITY_MAX_BYTES;
    this.communityMaxNodes = deps.communityMaxNodes ?? DEFAULT_COMMUNITY_MAX_NODES;
    this.hardCapRatio = deps.hardCapRatio !== undefined && deps.hardCapRatio !== null
        ? Number(deps.hardCapRatio)
        : DEFAULT_HARD_CAP_RATIO;
    this.runtimeEmergencyFreeze = false;
    this.runtimeFreezeReason = null;
  }

  /**
   * Activa o desactiva en caliente el freno de mano de emergencia (Waitlist)
   * invocado autónomamente por `SystemHealthGovernor` en estado `CRITICAL`.
   * Las lecturas y chats existentes continúan 100% operativos.
   *
   * @param {boolean} enabled
   * @param {string|null} [reason=null]
   */
  setRuntimeEmergencyFreeze(enabled, reason = null) {
    this.runtimeEmergencyFreeze = Boolean(enabled);
    this.runtimeFreezeReason = this.runtimeEmergencyFreeze
      ? (reason || 'Autoprotección por alta carga del sistema')
      : null;
  }

  isRuntimeEmergencyFreezeActive() {
    return Boolean(this.runtimeEmergencyFreeze);
  }

  /**
   * Obtiene métricas actuales de capacidad global y del usuario solicitante.
   *
   * @param {string|null} [userId]
   */
  async getCapacitySummary(userId = null) {
    const { data, error } = await this.supabase.rpc('get_community_tier_usage', {
      p_user_id: userId || null,
    });

    const usage = !error && data
      ? data
      : {
          global_bytes: 0,
          global_nodes: 0,
          global_rags: 0,
          user_bytes: 0,
          user_nodes: 0,
          user_rags: 0,
          waitlist_count: 0,
        };

    const globalBytes = Number(usage.global_bytes || 0);
    const globalNodes = Number(usage.global_nodes || 0);
    const hardCapBytes = Math.floor(this.communityMaxBytes * this.hardCapRatio);
    const hardCapNodes = Math.floor(this.communityMaxNodes * this.hardCapRatio);

    const bytesRatio = this.communityMaxBytes > 0 ? globalBytes / this.communityMaxBytes : 0;
    const nodesRatio = this.communityMaxNodes > 0 ? globalNodes / this.communityMaxNodes : 0;
    const effectiveRatio = Math.max(bytesRatio, nodesRatio);
    const hardCapReached = globalBytes >= hardCapBytes || globalNodes >= hardCapNodes;
    const emergencyFreeze = Boolean(this.runtimeEmergencyFreeze);
    const waitlistRequired = hardCapReached || emergencyFreeze;

    const communityConfigured = Boolean(
      process.env.COMMUNITY_NEO4J_URI && process.env.COMMUNITY_NEO4J_PASSWORD
    );

    return {
      available: !waitlistRequired,
      communityConfigured,
      waitlistRequired,
      runtimeEmergencyFreeze: emergencyFreeze,
      runtimeFreezeReason: this.runtimeFreezeReason,
      hardCapRatio: this.hardCapRatio,
      usagePercent: Math.min(100, Math.round(effectiveRatio * 1000) / 10),
      global: {
        usedBytes: globalBytes,
        maxBytes: this.communityMaxBytes,
        hardCapBytes,
        usedNodes: globalNodes,
        maxNodes: this.communityMaxNodes,
        hardCapNodes,
        activeRags: Number(usage.global_rags || 0),
        waitlistCount: Number(usage.waitlist_count || 0),
      },
      userQuota: {
        usedBytes: Number(usage.user_bytes || 0),
        maxBytes: this.userMaxBytes,
        usedNodes: Number(usage.user_nodes || 0),
        maxNodes: this.userMaxNodes,
        usedRags: Number(usage.user_rags || 0),
        maxRags: this.userMaxRags,
      },
    };
  }

  /**
   * Valida si una creación o ingesta sobre `render_community` puede proceder.
   *
   * @param {object} params
   * @param {string} params.userId
   * @param {number} [params.incomingBytes=0]
   * @param {number} [params.incomingNodes=0]
   * @param {boolean} [params.isNewRag=false]
   * @returns {Promise<{ allowed: boolean, status?: number, code?: string, message?: string, waitlistRequired?: boolean, summary: object }>}
   */
  async checkAdmission({ userId, incomingBytes = 0, incomingNodes = 0, isNewRag = false }) {
    const summary = await this.getCapacitySummary(userId);
    const projectedGlobalBytes = summary.global.usedBytes + Math.max(0, Number(incomingBytes) || 0);
    const projectedGlobalNodes = summary.global.usedNodes + Math.max(0, Number(incomingNodes) || 0);

    // 1. Freno de mano global (85% de capacidad segura) -> dispara formulario Waitlist
    if (
      summary.waitlistRequired ||
      projectedGlobalBytes > summary.global.hardCapBytes ||
      projectedGlobalNodes > summary.global.hardCapNodes
    ) {
      return {
        allowed: false,
        status: 503,
        code: 'COMMUNITY_CAPACITY_WAITLIST',
        waitlistRequired: true,
        message:
          'La instancia comunitaria gratuita alcanzó su umbral seguro de capacidad (85%). ' +
          'Únete a la lista de espera o conecta tu propia instancia gratuita de Neo4j AuraDB.',
        summary,
      };
    }

    // 2. Cuota de cantidad de RAGs gratuitos por usuario
    if (isNewRag && summary.userQuota.usedRags >= this.userMaxRags) {
      return {
        allowed: false,
        status: 429,
        code: 'USER_FREE_RAG_LIMIT_EXCEEDED',
        waitlistRequired: false,
        message: `Alcanzaste el límite de ${this.userMaxRags} nodos RAG gratuitos en la capa comunitaria. Puedes conectar tu propia instancia Neo4j AuraDB sin límite.`,
        summary,
      };
    }

    // 3. Cuota de bytes (60 MB) y nodos (25.000) por usuario
    const projectedUserBytes = summary.userQuota.usedBytes + Math.max(0, Number(incomingBytes) || 0);
    const projectedUserNodes = summary.userQuota.usedNodes + Math.max(0, Number(incomingNodes) || 0);

    if (projectedUserBytes > this.userMaxBytes) {
      const maxMb = Math.round(this.userMaxBytes / (1024 * 1024));
      return {
        allowed: false,
        status: 413,
        code: 'USER_FREE_STORAGE_QUOTA_EXCEEDED',
        waitlistRequired: false,
        message: `Esta ingesta supera tu cuota gratuita de ${maxMb} MB en Solertis Community. Activa el modo de curación inteligente o usa tu propia instancia Neo4j AuraDB.`,
        summary,
      };
    }

    if (projectedUserNodes > this.userMaxNodes) {
      return {
        allowed: false,
        status: 413,
        code: 'USER_FREE_NODE_QUOTA_EXCEEDED',
        waitlistRequired: false,
        message: `Esta ingesta supera tu cuota gratuita de ${this.userMaxNodes.toLocaleString()} nodos en Solertis Community.`,
        summary,
      };
    }

    return { allowed: true, waitlistRequired: false, summary };
  }

  /**
   * Registra a un interesado en la Waitlist oficial (`public.community_rag_waitlist`).
   */
  async joinWaitlist({ userId = null, email, desiredRagName = null, useCase = null, estimatedMb = null }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      const err = new Error('Debes proporcionar un correo electrónico válido para unirte a la lista de espera.');
      err.statusCode = 400;
      err.code = 'INVALID_WAITLIST_EMAIL';
      throw err;
    }

    const payload = {
      user_id: userId || null,
      email: cleanEmail,
      desired_rag_name: desiredRagName ? String(desiredRagName).trim().slice(0, 140) : null,
      use_case: useCase ? String(useCase).trim().slice(0, 1000) : null,
      estimated_mb: estimatedMb !== null && estimatedMb !== undefined && !Number.isNaN(Number(estimatedMb))
        ? Math.min(10000, Math.max(0, Number(estimatedMb)))
        : null,
      status: 'waiting',
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await this.supabase
      .from('community_rag_waitlist')
      .upsert(payload, { onConflict: 'email', ignoreDuplicates: true })
      .select('id, email, desired_rag_name, status, created_at')
      .maybeSingle();

    if (error) {
      throw new Error(`No se pudo registrar en la lista de espera: ${error.message}`);
    }

    // `ignoreDuplicates: true` + `maybeSingle()` devuelven `data === null` cuando el
    // email ya existía (ON CONFLICT DO NOTHING): respuesta idempotente sin PGRST116.
    if (!data) {
      return { alreadyRegistered: true, email: cleanEmail };
    }

    return data;
  }

  /**
   * Actualiza atómicamente los contadores `size_bytes` y `node_count` de un RAG tras ingesta.
   */
  async recordUsageDelta(ragId, bytesDelta = 0, nodesDelta = 0) {
    if (!ragId || (bytesDelta === 0 && nodesDelta === 0)) return null;
    const { data, error } = await this.supabase.rpc('atomic_increment_rag_storage_usage', {
      p_rag_id: ragId,
      p_bytes_delta: Math.round(Number(bytesDelta) || 0),
      p_nodes_delta: Math.round(Number(nodesDelta) || 0),
    });
    if (error) {
      this.logger.warn({ err: error.message, ragId }, '[CommunityQuotaGuard] Falló atomic_increment_rag_storage_usage');
      return null;
    }
    invalidateInferenceContext(ragId);
    return data;
  }
}

const communityQuotaGuard = new CommunityQuotaAndHardCapGuard();

module.exports = {
  CommunityQuotaAndHardCapGuard,
  communityQuotaGuard,
  DEFAULT_USER_MAX_BYTES,
  DEFAULT_USER_MAX_NODES,
  DEFAULT_USER_MAX_RAGS,
};
