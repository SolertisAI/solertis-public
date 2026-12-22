'use strict';

/**
 * @file AlertDispatcher.js
 * @description Canal de alertas gratuito ($0) con anti-spam (Patrón GoF Observer)
 *   para el `SystemHealthGovernor`.
 *
 * Características:
 *   - Envío mediante `fetch` nativo de Node.js 22 (timeout estricto 5s, fail-safe).
 *   - Soporta Telegram Bot API (`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`) y
 *     Webhook genérico opcional compatible con Discord/Slack (`ALERT_WEBHOOK_URL`).
 *   - Cooldown por clave de incidente (`ALERT_COOLDOWN_MS`, default 900.000 ms = 15 min)
 *     para evitar tormentas de spam.
 *   - Registro automático en `public.audit_logs` con acción `SYSTEM_GOVERNOR_TRANSITION`.
 *   - Mensajes claros y accionables en español.
 */

const defaultLogger = require('../../lib/logger');
const defaultAuditLogService = require('../AuditLogService');

const DEFAULT_COOLDOWN_MS = Number(process.env.ALERT_COOLDOWN_MS) || 900000; // 15 minutos
const FETCH_TIMEOUT_MS = 5000;

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

class AlertDispatcher {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.logger = deps.logger || defaultLogger;
    this.auditLogService = deps.auditLogService || defaultAuditLogService;
    this.fetchFn = deps.fetchFn || ((...args) => global.fetch(...args));
    this.cooldownMs = Number(deps.cooldownMs ?? process.env.ALERT_COOLDOWN_MS ?? DEFAULT_COOLDOWN_MS);
    this.timeoutMs = Number(deps.timeoutMs ?? FETCH_TIMEOUT_MS);
    this.nowFn = deps.nowFn || (() => Date.now());
    this._config = {
      telegramBotToken: deps.telegramBotToken,
      telegramChatId: deps.telegramChatId,
      webhookUrl: deps.webhookUrl,
    };

    /** @type {Map<string, number>} incidentKey -> lastSentAtMs */
    this._cooldownMap = new Map();
  }

  _getTelegramConfig() {
    const token = this._config.telegramBotToken !== undefined
      ? this._config.telegramBotToken
      : process.env.TELEGRAM_BOT_TOKEN;
    const chatId = this._config.telegramChatId !== undefined
      ? this._config.telegramChatId
      : process.env.TELEGRAM_CHAT_ID;
    return {
      token: token ? String(token).trim() : '',
      chatId: chatId ? String(chatId).trim() : '',
    };
  }

  _getWebhookUrl() {
    const url = this._config.webhookUrl !== undefined
      ? this._config.webhookUrl
      : process.env.ALERT_WEBHOOK_URL;
    return url ? String(url).trim() : '';
  }

  /**
   * Verifica si una clave de incidente está en cooldown anti-spam.
   * @param {string} incidentKey
   * @param {number} [now]
   * @returns {boolean}
   */
  isInCooldown(incidentKey, now = this.nowFn()) {
    const lastSent = this._cooldownMap.get(incidentKey);
    if (lastSent === undefined) return false;
    return now - lastSent < this.cooldownMs;
  }

  /**
   * Formatea un mensaje claro y accionable en español para Telegram (HTML) y texto plano.
   * @param {object} event
   * @returns {{ html: string, plain: string }}
   */
  formatMessage(event) {
    const state = event.toState || event.state || 'NORMAL';
    const isRecovery = event.type === 'state_transition' && event.toState === 'NORMAL';

    let badge = 'ℹ️';
    let title = 'Aviso del Watchdog Solertis';
    if (isRecovery) {
      badge = '✅';
      title = `Recuperación Automática -> ${state}`;
    } else if (state === 'CRITICAL' || event.type === 'outbox_dead_letter' || event.type === 'aura_heartbeat_failed') {
      badge = '🚨';
      title = event.type === 'state_transition'
        ? `Alerta CRÍTICA: ${event.fromState} -> ${event.toState}`
        : `Alerta Operativa (${event.type})`;
    } else if (state === 'ELEVATED' || event.type === 'llm_budget_warning' || event.type === 'llm_budget_exhausted') {
      badge = '⚠️';
      title = event.type === 'state_transition'
        ? `Alerta Preventiva: ${event.fromState} -> ${event.toState}`
        : `Alerta Presupuesto LLM (${event.type})`;
    }

    const actions = Array.isArray(event.actionsTaken) && event.actionsTaken.length > 0
      ? event.actionsTaken
      : ['Monitoreo continuo activo sin cambios disruptivos'];

    const mem = event.snapshot?.memory;
    const el = event.snapshot?.eventLoop;
    const metricsLine = mem
      ? `RSS ${mem.rssMb} MB / ${mem.limitMb} MB (${mem.rssPercent}%) | EventLoop p95: ${el?.p95Ms ?? 0} ms`
      : null;

    const humanLine = event.requiresHumanAction
      ? 'SÍ — Revisar panel /admin o logs en Render.'
      : 'NO — El sistema ya aplicó autoprotección autónoma ($0) y se recuperará solo.';

    const ts = event.timestamp || new Date(this.nowFn()).toISOString();

    const htmlLines = [
      `${badge} <b>[Solertis Watchdog] ${escapeHtml(title)}</b>`,
      `<b>Estado actual:</b> <code>${escapeHtml(state)}</code>${event.manual ? ' (override manual)' : ''}`,
      `<b>Disparador:</b> ${escapeHtml(event.reason || 'Sin detalle')}`,
      ...(metricsLine ? [`<b>Métricas:</b> ${escapeHtml(metricsLine)}`] : []),
      `<b>Acciones autónomas ya ejecutadas:</b>`,
      ...actions.map((a) => `• ${escapeHtml(a)}`),
      `<b>¿Requiere intervención humana?:</b> ${escapeHtml(humanLine)}`,
      `<i>${escapeHtml(ts)}</i>`,
    ];

    const plainLines = [
      `${badge} [Solertis Watchdog] ${title}`,
      `Estado actual: ${state}${event.manual ? ' (override manual)' : ''}`,
      `Disparador: ${event.reason || 'Sin detalle'}`,
      ...(metricsLine ? [`Métricas: ${metricsLine}`] : []),
      `Acciones autónomas ya ejecutadas:`,
      ...actions.map((a) => `- ${a}`),
      `¿Requiere intervención humana?: ${humanLine}`,
      ts,
    ];

    return {
      html: htmlLines.join('\n'),
      plain: plainLines.join('\n'),
    };
  }

  /**
   * Ejecuta un POST JSON con timeout estricto (5s) y manejo fail-safe.
   */
  async _postJsonSafe(url, body, channelName) {
    if (typeof this.fetchFn !== 'function') {
      return { channel: channelName, ok: false, skipped: true, reason: 'fetch_unavailable' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    try {
      const response = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const ok = Boolean(response && response.ok);
      if (!ok) {
        this.logger.warn(
          { channel: channelName, status: response?.status },
          '[AlertDispatcher] Respuesta no-2xx al despachar alerta'
        );
      }
      return { channel: channelName, ok, status: response?.status ?? null };
    } catch (err) {
      this.logger.warn(
        { channel: channelName, err: err.message },
        '[AlertDispatcher] Falló envío de alerta (fail-safe, app intacta)'
      );
      return { channel: channelName, ok: false, error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Interfaz del Patrón Observer: invocada por `SystemHealthGovernor.notifyObservers()`.
   * @param {object} event
   */
  async update(event) {
    return this.dispatchAlert(event.incidentKey || event.type || 'generic_alert', event);
  }

  /**
   * Despacha una alerta aplicando deduplicación por cooldown y registrando en `audit_logs`.
   * @param {string} incidentKey
   * @param {object} event
   * @param {{ bypassCooldown?: boolean }} [opts]
   */
  async dispatchAlert(incidentKey, event, opts = {}) {
    const now = this.nowFn();
    const bypassCooldown = Boolean(opts.bypassCooldown);

    if (!bypassCooldown && this.isInCooldown(incidentKey, now)) {
      return {
        sent: false,
        suppressed: true,
        incidentKey,
        reason: 'cooldown_active',
        channels: [],
      };
    }

    this._cooldownMap.set(incidentKey, now);

    // 1. Registrar en audit_logs (fail-safe)
    try {
      if (this.auditLogService && typeof this.auditLogService.logEvent === 'function') {
        await this.auditLogService.logEvent(
          null,
          'SYSTEM_GOVERNOR_TRANSITION',
          incidentKey,
          null,
          {
            type: event.type || 'alert',
            fromState: event.fromState || null,
            toState: event.toState || event.state || null,
            reason: event.reason || null,
            actionsTaken: event.actionsTaken || [],
            manual: Boolean(event.manual),
            actor: event.actor || null,
            requiresHumanAction: Boolean(event.requiresHumanAction),
          }
        );
      }
    } catch (auditErr) {
      this.logger.warn({ err: auditErr.message }, '[AlertDispatcher] Error registrando evento en audit_logs');
    }

    // 2. Despachar por canales configurados en paralelo
    const { html, plain } = this.formatMessage(event);
    const promises = [];

    const tg = this._getTelegramConfig();
    if (tg.token && tg.chatId) {
      const tgUrl = `https://api.telegram.org/bot${tg.token}/sendMessage`;
      promises.push(
        this._postJsonSafe(
          tgUrl,
          {
            chat_id: tg.chatId,
            text: html,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          },
          'telegram'
        )
      );
    }

    const webhookUrl = this._getWebhookUrl();
    if (webhookUrl) {
      promises.push(
        this._postJsonSafe(
          webhookUrl,
          {
            content: plain, // Discord
            text: plain,    // Slack / genérico
          },
          'webhook'
        )
      );
    }

    if (promises.length === 0) {
      return {
        sent: false,
        suppressed: false,
        incidentKey,
        reason: 'no_channels_configured',
        channels: [],
      };
    }

    const results = await Promise.all(promises);
    const anyOk = results.some((r) => r.ok);

    return {
      sent: anyOk,
      suppressed: false,
      incidentKey,
      channels: results,
    };
  }

  /**
   * Envía un mensaje de prueba inmediato (sin cooldown) desde el panel admin.
   */
  async sendTestAlert(actor = 'admin', currentState = 'NORMAL', snapshot = null) {
    return this.dispatchAlert(
      'manual_test_alert',
      {
        type: 'test_alert',
        state: currentState,
        reason: `Prueba manual de canal de alertas disparada por ${actor}`,
        actionsTaken: ['Verificación de conectividad Telegram / Webhook ($0)'],
        requiresHumanAction: false,
        manual: true,
        actor,
        snapshot,
        timestamp: new Date(this.nowFn()).toISOString(),
      },
      { bypassCooldown: true }
    );
  }

  resetCooldowns() {
    this._cooldownMap.clear();
  }
}

const alertDispatcher = new AlertDispatcher();

module.exports = {
  AlertDispatcher,
  alertDispatcher,
  DEFAULT_COOLDOWN_MS,
  FETCH_TIMEOUT_MS,
};
