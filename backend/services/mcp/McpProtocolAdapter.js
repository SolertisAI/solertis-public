'use strict';

/**
 * @file McpProtocolAdapter.js
 * @description Patrón Adapter (GoF) para el protocolo Anthropic MCP / JSON-RPC 2.0 (CU12).
 *
 * Adapta:
 * - Comandos de dominio (`IMcpToolCommand`) → lista de descriptores MCP (`toMcpToolList`)
 * - Resultados nativos de dominio → `{ content: [{ type: 'text', text: '...' }] }` (`toMcpContentResponse`)
 * - Errores de ejecución de herramienta → `{ isError: true, content: [...] }` (`toMcpToolErrorResponse`)
 * - Errores de protocolo → JSON-RPC 2.0 `{ jsonrpc: '2.0', error: { code, message }, id }` (`toMcpErrorResponse`)
 * - JSON Schema de herramientas MCP externas → forma Zod para `McpServer.tool(...)` (`jsonSchemaToZodShape`)
 */

const { z } = require('zod');

class McpProtocolAdapter {
  /**
   * Adapta una colección de comandos (`IMcpToolCommand` o descriptores planos)
   * al formato estándar `tools/list` de MCP.
   *
   * @param {Array<object>} commands
   * @returns {Array<{ name: string, description: string, inputSchema: object }>}
   */
  static toMcpToolList(commands = []) {
    return commands.map((cmd) => {
      const desc = typeof cmd.getToolDescriptor === 'function' ? cmd.getToolDescriptor() : cmd;
      return {
        name: desc.name,
        description: desc.description || '',
        inputSchema: desc.inputSchema || { type: 'object', properties: {} },
      };
    });
  }

  /**
   * Adapta un resultado de dominio al formato `tools/call` de MCP.
   *
   * @param {any} domainResult
   * @returns {{ content: Array<{ type: 'text', text: string }> }}
   */
  static toMcpContentResponse(domainResult) {
    const text = typeof domainResult === 'string'
      ? domainResult
      : JSON.stringify(domainResult ?? null, null, 2);

    return {
      content: [{ type: 'text', text }],
    };
  }

  /**
   * Adapta un error de ejecución de herramienta a una respuesta MCP `isError: true`.
   *
   * @param {string} message
   * @returns {{ isError: true, content: Array<{ type: 'text', text: string }> }}
   */
  static toMcpToolErrorResponse(message) {
    return {
      isError: true,
      content: [{ type: 'text', text: String(message || 'Error ejecutando herramienta MCP') }],
    };
  }

  /**
   * Adapta un error de protocolo/sesión al formato JSON-RPC 2.0.
   *
   * @param {number} code
   * @param {string} message
   * @param {string|number|null} [id=null]
   * @returns {{ jsonrpc: '2.0', error: { code: number, message: string }, id: string|number|null }}
   */
  static toMcpErrorResponse(code, message, id = null) {
    return {
      jsonrpc: '2.0',
      error: {
        code: Number(code) || -32603,
        message: String(message || 'Internal error'),
      },
      id,
    };
  }

  /**
   * Convierte un JSON Schema simple (`properties`, `required`) en un objeto de campos Zod
   * compatible con `McpServer.tool(name, description, zodShape, handler)`.
   *
   * @param {object|string|null} rawSchema
   * @returns {Record<string, import('zod').ZodTypeAny>}
   */
  static jsonSchemaToZodShape(rawSchema) {
    let inputSchema = {};
    if (typeof rawSchema === 'string') {
      try {
        inputSchema = JSON.parse(rawSchema);
      } catch {
        inputSchema = {};
      }
    } else if (rawSchema && typeof rawSchema === 'object') {
      inputSchema = rawSchema;
    }

    const props = inputSchema.properties || {};
    const requiredSet = new Set(Array.isArray(inputSchema.required) ? inputSchema.required : []);
    const zodShape = {};

    for (const [key, prop] of Object.entries(props)) {
      const propObj = prop && typeof prop === 'object' ? prop : {};
      const propType = propObj.type || 'string';
      let zodField;

      switch (propType) {
        case 'number':
        case 'integer':
          zodField = z.number();
          break;
        case 'boolean':
          zodField = z.boolean();
          break;
        case 'array':
          zodField = z.array(z.any());
          break;
        case 'object':
          zodField = z.record(z.any());
          break;
        default:
          zodField = z.string();
      }

      if (propObj.description) {
        zodField = zodField.describe(propObj.description);
      }

      const isRequired = Boolean(propObj.required) || requiredSet.has(key);
      zodShape[key] = isRequired ? zodField : zodField.optional();
    }

    return zodShape;
  }
}

module.exports = McpProtocolAdapter;
