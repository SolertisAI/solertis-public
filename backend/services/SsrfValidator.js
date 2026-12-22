'use strict';

/**
 * @file SsrfValidator.js
 * @description Servicio desacoplado para la detección y mitigación de ataques SSRF
 *   (Server-Side Request Forgery) en URLs y endpoints remotos.
 *
 * Principios SOLID:
 *   - Single Responsibility (SRP): Encapsula análisis de protocolo, resolución DNS y rangos IP.
 *   - Open/Closed (OCP): Parametrizable vía opciones (`allowPrivateIp`, `dnsLookup`, `allowedSchemes`).
 *   - Dependency Injection (DI): Inyectable en `McpNodeService` y `SqlIngestionService`.
 */

const dns = require('dns').promises;
const net = require('net');

class SsrfValidationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'SsrfValidationError';
    this.statusCode = statusCode;
    this.code = 'SSRF_BLOCKED';
  }
}

class SsrfValidator {
  /**
   * @param {object} [options]
   * @param {boolean} [options.allowPrivateIp] - Permitir IPs privadas (ej. desarrollo local).
   *   En producción (NODE_ENV=production) se fuerza a false, ignorando ALLOW_LOCAL_DB/ALLOW_PRIVATE_IP.
   * @param {boolean} [options.allowVpcInternal] - Permitir subredes RFC1918 (enterprise VPC) sin loopback/IMDS.
   * @param {string[]} [options.allowedSchemes] - Esquemas de protocolo aceptados (default ['http:', 'https:'])
   * @param {function} [options.dnsLookup] - Función asíncrona de resolución DNS (para tests TDD)
   */
  constructor(options = {}) {
    const isProduction = process.env.NODE_ENV === 'production';
    this.allowPrivateIp = isProduction ? false : (options.allowPrivateIp ?? (process.env.ALLOW_PRIVATE_IP === 'true' || process.env.ALLOW_LOCAL_DB === 'true'));
    this.allowVpcInternal = options.allowVpcInternal ?? (process.env.ALLOW_VPC_INTERNAL_DB === 'true');
    this.allowedSchemes = options.allowedSchemes || ['http:', 'https:'];
    this.dnsLookup = options.dnsLookup || (async (host) => {
      const results = await dns.lookup(host, { all: true });
      return results.map(r => r.address);
    });
  }

  /**
   * Valida una URL completa contra esquemas no permitidos y SSRF.
   * @param {string} urlString
   * @returns {Promise<URL>} URL parseada
   * @throws {SsrfValidationError} si la URL es inválida, usa un esquema no permitido o resuelve a IP privada.
   */
  async validateUrl(urlString) {
    if (!urlString || typeof urlString !== 'string' || !urlString.trim()) {
      throw new SsrfValidationError('URL no especificada o inválida');
    }

    let parsed;
    try {
      parsed = new URL(urlString.trim());
    } catch {
      throw new SsrfValidationError(`URL malformada: ${urlString}`);
    }

    if (!this.allowedSchemes.includes(parsed.protocol)) {
      throw new SsrfValidationError(`Protocolo no permitido: ${parsed.protocol}. Solo se permite HTTP/HTTPS`);
    }

    await this.validateHost(parsed.hostname);
    return parsed;
  }

  /**
   * Valida un hostname o dirección IP contra IPs privadas y reservadas.
   * @param {string} hostname
   * @throws {SsrfValidationError}
   */
  async validateHost(hostname) {
    if (!hostname || typeof hostname !== 'string' || !hostname.trim()) {
      throw new SsrfValidationError('Hostname no especificado');
    }

    const rawHost = hostname.trim().toLowerCase();
    // Remover corchetes de IPv6 (ej. [::1] -> ::1, [fe80::1] -> fe80::1)
    const host = rawHost.replace(/^\[|\]$/g, '');

    // Bloqueo explícito de endpoints conocidos de metadatos de proveedores Cloud (IMDS)
    if (host === 'metadata.google.internal' || host.includes('169-254-169-254') || host.includes('169.254.169.254')) {
      throw new SsrfValidationError(`SSRF bloqueado: host de metadatos detectado (${hostname})`);
    }

    let addresses;
    if (net.isIP(host)) {
      addresses = [host];
    } else {
      try {
        addresses = await this.dnsLookup(host);
      } catch (err) {
        if (err instanceof SsrfValidationError) throw err;
        throw new SsrfValidationError(`No se pudo resolver DNS para host: ${hostname}`);
      }
    }

    if (!addresses || addresses.length === 0) {
      throw new SsrfValidationError(`Respuesta DNS vacía para host: ${hostname}`);
    }

    for (const ip of addresses) {
      if (!this.isPrivateIp(ip)) continue;

      // Clasificar la IP privada para aplicar la política correcta
      if (this.isLoopbackOrImds(ip)) {
        // Loopback e IMDS: SIEMPRE bloqueados (incluso con ALLOW_VPC_INTERNAL_DB)
        throw new SsrfValidationError(`SSRF bloqueado: dirección de loopback/IMDS no permitida para host ${hostname} (${ip})`);
      }

      if (this.isRfc1918(ip)) {
        // RFC1918: permitida solo si ALLOW_VPC_INTERNAL_DB está habilitado
        if (this.allowVpcInternal) {
          continue;
        }
        throw new SsrfValidationError(`SSRF bloqueado: IP RFC1918 detectada para host ${hostname} (${ip}). Habilite ALLOW_VPC_INTERNAL_DB si es una BD en VPC interna.`);
      }

      // Otras privadas (CGNAT, link-local, ULA, reservadas): permitidas solo con allowPrivateIp explícito
      if (this.allowPrivateIp) {
        continue;
      }
      throw new SsrfValidationError(`SSRF bloqueado: IP privada/reservada detectada para host ${hostname} (${ip})`);
    }
  }

  /**
   * Clasifica una IP como loopback o endpoint IMDS de nube.
   * @param {string} ip
   * @returns {boolean}
   */
  isLoopbackOrImds(ip) {
    if (!ip || typeof ip !== 'string') return false;
    const checkIp = ip.trim().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '').toLowerCase();
    return /^127\./.test(checkIp) || checkIp === '::1' || /^169\.254\./.test(checkIp) || checkIp === '169.254.169.254';
  }

  /**
   * Clasifica una IP como RFC1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16).
   * @param {string} ip
   * @returns {boolean}
   */
  isRfc1918(ip) {
    if (!ip || typeof ip !== 'string') return false;
    const checkIp = ip.trim().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '').toLowerCase();
    return /^10\./.test(checkIp) || /^172\.(1[6-9]|2\d|3[01])\./.test(checkIp) || /^192\.168\./.test(checkIp);
  }

  /**
   * Comprueba si una IP dada pertenece a un rango privado, de loopback o reservado.
   * @param {string} ip
   * @returns {boolean}
   */
  isPrivateIp(ip) {
    if (!ip || typeof ip !== 'string') return true;

    // Normalizar IPv6 con corchetes e IPv4 mapeada a IPv6 (ej. [::1] -> ::1, ::ffff:127.0.0.1 -> 127.0.0.1)
    let checkIp = ip.trim().replace(/^\[|\]$/g, '');
    if (checkIp.startsWith('::ffff:')) {
      checkIp = checkIp.replace(/^::ffff:/, '');
    }

    const privatePatterns = [
      /^10\./,                                    // 10.0.0.0/8 (RFC 1918)
      /^172\.(1[6-9]|2\d|3[01])\./,              // 172.16.0.0/12 (RFC 1918)
      /^192\.168\./,                              // 192.168.0.0/16 (RFC 1918)
      /^127\./,                                   // 127.0.0.0/8 (Loopback)
      /^169\.254\./,                              // 169.254.0.0/16 (Link-local / IMDS)
      /^0\./,                                     // 0.0.0.0/8
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // 100.64.0.0/10 (CGNAT)
      /^::1$/,                                    // IPv6 loopback
      /^fe80:/i,                                  // IPv6 link-local
      /^fc00:/i,                                  // IPv6 ULA
      /^fd00:/i,                                  // IPv6 ULA
      /^::$/,                                     // IPv6 unspecified
    ];

    return privatePatterns.some(re => re.test(checkIp));
  }
}

SsrfValidator.SsrfValidationError = SsrfValidationError;
SsrfValidator.defaultInstance = new SsrfValidator();

module.exports = SsrfValidator;
