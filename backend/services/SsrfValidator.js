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
const ipaddr = require('ipaddr.js');

const NAT64_PREFIX = ipaddr.parseCIDR('64:ff9b::/96');
const DANGEROUS_LIBPQ_PARAMS = new Set(['host', 'hostaddr', 'options']);
const DISALLOWED_SQL_SCHEMES = new Set([
  'file:',
  'http:',
  'https:',
  'ftp:',
  'gopher:',
  'javascript:',
  'data:',
  'ldap:',
  'ldaps:',
]);

function cleanIpLiteral(ip) {
  return String(ip || '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
}

function extractNat64EmbeddedIpv4(addr) {
  if (!addr || addr.kind() !== 'ipv6') return null;
  if (!addr.match(NAT64_PREFIX)) return null;
  const parts = addr.parts;
  return ipaddr.fromByteArray([
    (parts[6] >> 8) & 0xff,
    parts[6] & 0xff,
    (parts[7] >> 8) & 0xff,
    parts[7] & 0xff,
  ]);
}

function parseNormalizedIp(ip) {
  if (!ip || typeof ip !== 'string') return null;
  const clean = cleanIpLiteral(ip);
  if (!clean) return null;
  let addr = ipaddr.parse(clean);
  if (addr.kind() === 'ipv6' && addr.isIPv4MappedAddress()) {
    addr = addr.toIPv4Address();
  }
  return addr;
}

function looksLikeIpOrShorthand(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const clean = cleanIpLiteral(raw);
  if (!clean) return false;
  if (clean.includes(':')) return true;
  return /^(?:\d+|0x[0-9a-f]+|\d+(?:\.\d+){1,3}|(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){1,3})$/i.test(clean);
}

function parseLibpqKeyValueDsn(dsn) {
  const pairs = [];
  let i = 0;
  const len = dsn.length;

  while (i < len) {
    while (i < len && /\s/.test(dsn[i])) i++;
    if (i >= len) break;

    const eqIdx = dsn.indexOf('=', i);
    if (eqIdx === -1) {
      throw new SsrfValidationError('Formato DSN SQL inválido o ambiguo');
    }

    const key = dsn.slice(i, eqIdx).trim();
    if (!key || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
      throw new SsrfValidationError(`Clave DSN SQL inválida o ambigua: "${key}"`);
    }

    i = eqIdx + 1;
    while (i < len && /\s/.test(dsn[i])) i++;

    let value = '';
    if (i < len && (dsn[i] === "'" || dsn[i] === '"')) {
      const quote = dsn[i++];
      let closed = false;
      while (i < len) {
        if (dsn[i] === '\\' && i + 1 < len) {
          value += dsn[i + 1];
          i += 2;
          continue;
        }
        if (dsn[i] === quote) {
          i++;
          closed = true;
          break;
        }
        value += dsn[i++];
      }
      if (!closed) {
        throw new SsrfValidationError('Formato DSN SQL inválido: comillas sin cerrar');
      }
    } else {
      const start = i;
      while (i < len && !/\s/.test(dsn[i])) i++;
      value = dsn.slice(start, i);
    }

    pairs.push({ key: key.toLowerCase(), value });
  }

  return pairs;
}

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
    this._allowVpcInternalOverride = typeof options.allowVpcInternal === 'boolean'
      ? options.allowVpcInternal
      : null;
    this.allowedSchemes = options.allowedSchemes || ['http:', 'https:'];
    this.dnsLookup = options.dnsLookup || (async (host) => {
      const results = await dns.lookup(host, { all: true, verbatim: true });
      return results.map(r => r.address);
    });
  }

  /**
   * Evalúa allowVpcInternal respetando un override booleano explícito en constructor,
   * o dinámicamente desde env vars (jamás permitido en NODE_ENV === 'production').
   * @returns {boolean}
   */
  get allowVpcInternal() {
    if (process.env.NODE_ENV === 'production') return false;
    if (typeof this._allowVpcInternalOverride === 'boolean') {
      return this._allowVpcInternalOverride;
    }
    return process.env.ALLOW_VPC_INTERNAL_DB === 'true';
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
   * Parsea y valida síncronamente una cadena de conexión SQL (URL o DSN key-value).
   * Rechaza formatos ambiguos, sockets Unix, multi-host con coma y parámetros libpq peligrosos.
   * @param {string} connectionString
   * @returns {{ hosts: string[], isDsn: boolean, parsedUrl: URL|null }}
   */
  parseAndValidateSqlConnectionString(connectionString) {
    if (!connectionString || typeof connectionString !== 'string' || !connectionString.trim()) {
      throw new SsrfValidationError('Connection string SQL no especificado o inválido');
    }

    const trimmed = connectionString.trim();
    const isUrlFormat = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);

    if (isUrlFormat) {
      let parsed;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw new SsrfValidationError('Connection string SQL malformado o ambiguo');
      }

      if (DISALLOWED_SQL_SCHEMES.has(parsed.protocol.toLowerCase())) {
        throw new SsrfValidationError(`Protocolo SQL no permitido: ${parsed.protocol}`);
      }

      // Verificar parámetros libpq peligrosos en query string (case-insensitive)
      for (const key of parsed.searchParams.keys()) {
        if (DANGEROUS_LIBPQ_PARAMS.has(key.toLowerCase())) {
          throw new SsrfValidationError(
            `Parámetro libpq peligroso no permitido en connection string SQL: ${key}`
          );
        }
      }

      // Verificar autoridad cruda para detectar comas multi-host o sockets Unix percent-encoded
      const afterScheme = trimmed.slice(trimmed.indexOf('://') + 3);
      const authorityEnd = afterScheme.search(/[/?#]/);
      const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
      const atIdx = authority.lastIndexOf('@');
      const rawHostPort = atIdx === -1 ? authority : authority.slice(atIdx + 1);

      let decodedRawHost = rawHostPort;
      try {
        decodedRawHost = decodeURIComponent(rawHostPort);
      } catch {
        throw new SsrfValidationError('Codificación inválida en el host de la cadena de conexión SQL');
      }

      if (decodedRawHost.includes('/') || decodedRawHost.includes('\\')) {
        throw new SsrfValidationError('Sockets Unix no permitidos en connection string SQL');
      }
      if (decodedRawHost.includes(',') || parsed.hostname.includes(',')) {
        throw new SsrfValidationError('Multi-host con coma no permitido en connection string SQL');
      }

      let hostname = parsed.hostname;
      try {
        hostname = decodeURIComponent(hostname);
      } catch {
        throw new SsrfValidationError('Hostname SQL con codificación inválida');
      }

      hostname = cleanIpLiteral(hostname);
      if (!hostname) {
        throw new SsrfValidationError('Hostname SQL vacío o socket Unix implícito no permitido');
      }
      if (hostname.includes('/') || hostname.includes('\\') || hostname.includes(',')) {
        throw new SsrfValidationError('Hostname SQL inválido: contiene socket Unix o multi-host');
      }

      return { hosts: [hostname], isDsn: false, parsedUrl: parsed };
    }

    // Formato DSN key-value (ej. host=foo port=5432 dbname=bar o hostaddr=...)
    const pairs = parseLibpqKeyValueDsn(trimmed);
    const hosts = [];

    for (const { key, value } of pairs) {
      if (key === 'options') {
        throw new SsrfValidationError('Parámetro libpq peligroso no permitido en DSN SQL: options');
      }
      if (key === 'host' || key === 'hostaddr') {
        const cleanVal = cleanIpLiteral(value);
        if (!cleanVal) {
          throw new SsrfValidationError(`Valor vacío en parámetro DSN SQL: ${key}`);
        }
        if (cleanVal.includes('/') || cleanVal.includes('\\')) {
          throw new SsrfValidationError(`Sockets Unix no permitidos en parámetro DSN SQL: ${key}`);
        }
        if (cleanVal.includes(',')) {
          throw new SsrfValidationError(`Multi-host con coma no permitido en parámetro DSN SQL: ${key}`);
        }
        hosts.push(cleanVal);
      }
    }

    if (hosts.length === 0) {
      throw new SsrfValidationError('No se pudo extraer un host válido de la cadena de conexión SQL');
    }

    return { hosts, isDsn: true, parsedUrl: null };
  }

  /**
   * Valida síncronamente una cadena de conexión SQL y asíncronamente cada host resuelto vía DNS.
   * @param {string} connectionString
   * @returns {Promise<{ hosts: string[], isDsn: boolean, parsedUrl: URL|null }>}
   */
  async validateSqlConnectionAsync(connectionString) {
    const parsed = this.parseAndValidateSqlConnectionString(connectionString);
    for (const host of parsed.hosts) {
      await this.validateHost(host);
    }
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
    // Remover corchetes de IPv6 y scope ID (ej. [::1] -> ::1, [fe80::1%eth0] -> fe80::1)
    const host = cleanIpLiteral(rawHost);

    // Bloqueo explícito de endpoints conocidos de metadatos de proveedores Cloud (IMDS)
    if (host === 'metadata.google.internal' || host.includes('169-254-169-254') || host.includes('169.254.169.254')) {
      throw new SsrfValidationError(`SSRF bloqueado: host de metadatos detectado (${hostname})`);
    }

    let addresses;
    if (net.isIP(host) || looksLikeIpOrShorthand(host)) {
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
        // RFC1918: permitida solo si ALLOW_VPC_INTERNAL_DB está habilitado (no en producción)
        if (this.allowVpcInternal) {
          continue;
        }
        throw new SsrfValidationError(`SSRF bloqueado: IP RFC1918 detectada para host ${hostname} (${ip}). Habilite ALLOW_VPC_INTERNAL_DB si es una BD en VPC interna.`);
      }

      // Otras no-unicast (CGNAT, link-local, ULA, NAT64, reservadas): permitidas solo con allowPrivateIp explícito (no en producción)
      if (this.allowPrivateIp) {
        continue;
      }
      throw new SsrfValidationError(`SSRF bloqueado: IP privada/reservada detectada para host ${hostname} (${ip})`);
    }
  }

  /**
   * Clasifica una IP como loopback, unspecified o endpoint IMDS/link-local de nube
   * (incluyendo IPv4-mapped IPv6 y NAT64 64:ff9b::/96).
   * @param {string} ip
   * @returns {boolean}
   */
  isLoopbackOrImds(ip) {
    if (!ip || typeof ip !== 'string') return false;
    let addr;
    try {
      addr = parseNormalizedIp(ip);
    } catch {
      return false;
    }
    if (!addr) return false;

    const nat64Embedded = extractNat64EmbeddedIpv4(addr);
    if (nat64Embedded) {
      const embRange = nat64Embedded.range();
      return embRange === 'loopback' || embRange === 'linkLocal' || embRange === 'unspecified';
    }

    const range = addr.range();
    return range === 'loopback' || range === 'linkLocal' || range === 'unspecified';
  }

  /**
   * Clasifica una IP como RFC1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16).
   * @param {string} ip
   * @returns {boolean}
   */
  isRfc1918(ip) {
    if (!ip || typeof ip !== 'string') return false;
    let addr;
    try {
      addr = parseNormalizedIp(ip);
    } catch {
      return false;
    }
    if (!addr) return false;
    return addr.kind() === 'ipv4' && addr.range() === 'private';
  }

  /**
   * Comprueba si una IP dada NO es estrictamente unicast (privada, loopback,
   * link-local, ULA, CGNAT, NAT64 no-unicast, reservada, etc.).
   * @param {string} ip
   * @returns {boolean}
   */
  isPrivateIp(ip) {
    if (!ip || typeof ip !== 'string') return true;
    const clean = cleanIpLiteral(ip);
    if (!clean) return true;

    let addr;
    try {
      addr = parseNormalizedIp(clean);
    } catch {
      // Si parece una IP malformada/ofuscada (ej. 0x7f000001, 0177.0.0.1, 2130706433), bloquear
      return looksLikeIpOrShorthand(clean);
    }
    if (!addr) return true;

    // Bloquear explícitamente prefijo NAT64 64:ff9b::/96 si los últimos 32 bits no son unicast
    const nat64Embedded = extractNat64EmbeddedIpv4(addr);
    if (nat64Embedded && nat64Embedded.range() !== 'unicast') {
      return true;
    }

    // Exigir estrictamente rango 'unicast'
    return addr.range() !== 'unicast';
  }
}

SsrfValidator.SsrfValidationError = SsrfValidationError;
SsrfValidator.defaultInstance = new SsrfValidator();

module.exports = SsrfValidator;
