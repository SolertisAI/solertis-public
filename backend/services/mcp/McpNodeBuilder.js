'use strict';

/**
 * @file McpNodeBuilder.js
 * @description Patrón Builder (GoF) con whitelist estricta anti-Mass Assignment (CU07).
 *
 * Responsabilidades:
 * - Normaliza nombres `camelCase` → `snake_case`.
 * - Aplica whitelist estricta de campos permitidos en creación y actualización.
 * - Acota `timeout_ms` en `[1000, 30000]`.
 * - Fuerza `runtime = 'external-http'` y `price_per_call_cents = 0`.
 * - Nunca permite inyectar campos protegidos (`creator_id`, `creator_username`,
 *   `is_verified`, `verified`, `rating`, `total_calls`, `unique_users`,
 *   `avg_response_ms`, `revenue_generated_cents`, `is_active`, `id`, `created_at`).
 */

const CREATE_WHITELIST = Object.freeze([
  'title',
  'description',
  'tags',
  'tool_name',
  'tool_description',
  'input_schema',
  'output_schema',
  'endpoint_url',
  'timeout_ms',
  'visibility',
]);

const UPDATE_WHITELIST = Object.freeze([
  'title',
  'description',
  'tags',
  'tool_description',
  'input_schema',
  'output_schema',
  'endpoint_url',
  'timeout_ms',
  'visibility',
]);

const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 30000;

function pickField(body, snakeKey, camelKey) {
  if (body[snakeKey] !== undefined) return body[snakeKey];
  if (camelKey && body[camelKey] !== undefined) return body[camelKey];
  return undefined;
}

function clampTimeout(rawTimeout, defaultValue = undefined) {
  if (rawTimeout === undefined || rawTimeout === null) return defaultValue;
  const parsed = Number(rawTimeout);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.min(Math.max(Math.trunc(parsed), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

class McpNodeBuilder {
  /**
   * Construye el payload sanitizado para insertar un nuevo `mcp_nodes`.
   *
   * @param {object} rawBody
   * @param {string} userId
   * @param {string} [username='unknown']
   * @returns {object}
   */
  static buildCreatePayload(rawBody = {}, userId, username = 'unknown') {
    const body = rawBody && typeof rawBody === 'object' ? rawBody : {};

    const visibility = body.visibility === 'public' ? 'public' : 'private';
    const tags = Array.isArray(body.tags) ? body.tags : [];

    return {
      title: body.title,
      description: body.description || '',
      tags,
      tool_name: pickField(body, 'tool_name', 'toolName'),
      tool_description: pickField(body, 'tool_description', 'toolDescription'),
      input_schema: pickField(body, 'input_schema', 'inputSchema'),
      output_schema: pickField(body, 'output_schema', 'outputSchema') ?? null,
      runtime: 'external-http',
      endpoint_url: pickField(body, 'endpoint_url', 'endpointUrl'),
      timeout_ms: clampTimeout(pickField(body, 'timeout_ms', 'timeoutMs'), MAX_TIMEOUT_MS),
      price_per_call_cents: 0,
      creator_id: userId,
      creator_username: username || 'unknown',
      visibility,
    };
  }

  /**
   * Construye el payload sanitizado para actualizar un `mcp_nodes` existente
   * aplicando estrictamente `UPDATE_WHITELIST`.
   *
   * @param {object} rawBody
   * @returns {object}
   */
  static buildUpdatePayload(rawBody = {}) {
    const body = rawBody && typeof rawBody === 'object' ? rawBody : {};
    const safe = {};

    if (body.title !== undefined) safe.title = body.title;
    if (body.description !== undefined) safe.description = body.description;
    if (body.tags !== undefined) safe.tags = body.tags;

    const toolDescription = pickField(body, 'tool_description', 'toolDescription');
    if (toolDescription !== undefined) safe.tool_description = toolDescription;

    const inputSchema = pickField(body, 'input_schema', 'inputSchema');
    if (inputSchema !== undefined) safe.input_schema = inputSchema;

    const outputSchema = pickField(body, 'output_schema', 'outputSchema');
    if (outputSchema !== undefined) safe.output_schema = outputSchema;

    const endpointUrl = pickField(body, 'endpoint_url', 'endpointUrl');
    if (endpointUrl !== undefined) safe.endpoint_url = endpointUrl;

    const timeoutMs = clampTimeout(pickField(body, 'timeout_ms', 'timeoutMs'));
    if (timeoutMs !== undefined) safe.timeout_ms = timeoutMs;

    if (body.visibility === 'public' || body.visibility === 'private') {
      safe.visibility = body.visibility;
    }

    safe.runtime = 'external-http';
    safe.price_per_call_cents = 0;

    return safe;
  }
}

McpNodeBuilder.CREATE_WHITELIST = CREATE_WHITELIST;
McpNodeBuilder.UPDATE_WHITELIST = UPDATE_WHITELIST;

module.exports = McpNodeBuilder;
