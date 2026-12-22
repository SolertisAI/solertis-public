'use strict';

const SsrfValidator = require('../services/SsrfValidator');

describe('SsrfValidator Unit Tests (TDD)', () => {
  let validator;

  beforeEach(() => {
    validator = new SsrfValidator({ allowPrivateIp: false });
  });

  describe('Protocol & Scheme Validation', () => {
    it('should reject invalid or missing URL inputs', async () => {
      await expect(validator.validateUrl(null)).rejects.toThrow(SsrfValidator.SsrfValidationError);
      await expect(validator.validateUrl('')).rejects.toThrow(SsrfValidator.SsrfValidationError);
      await expect(validator.validateUrl('not-a-url')).rejects.toThrow(SsrfValidator.SsrfValidationError);
    });

    it('should reject non-HTTP/HTTPS protocols', async () => {
      await expect(validator.validateUrl('file:///etc/passwd')).rejects.toThrow(/Protocolo no permitido/);
      await expect(validator.validateUrl('ftp://example.com/file')).rejects.toThrow(/Protocolo no permitido/);
      await expect(validator.validateUrl('gopher://127.0.0.1:70')).rejects.toThrow(/Protocolo no permitido/);
    });

    it('should accept valid HTTP and HTTPS URLs', async () => {
      const mockDns = jest.fn().mockResolvedValue(['93.184.216.34']);
      const customValidator = new SsrfValidator({ allowPrivateIp: false, dnsLookup: mockDns });
      
      const parsedHttp = await customValidator.validateUrl('http://example.com/mcp');
      expect(parsedHttp.hostname).toBe('example.com');

      const parsedHttps = await customValidator.validateUrl('https://api.github.com:8443/mcp?tool=test');
      expect(parsedHttps.hostname).toBe('api.github.com');
    });
  });

  describe('IP Range Filtering (IPv4 & IPv6)', () => {
    it('should reject IPv4 loopback, private, and link-local addresses', () => {
      expect(validator.isPrivateIp('127.0.0.1')).toBe(true);
      expect(validator.isPrivateIp('127.0.1.10')).toBe(true);
      expect(validator.isPrivateIp('10.0.0.1')).toBe(true);
      expect(validator.isPrivateIp('172.16.0.1')).toBe(true);
      expect(validator.isPrivateIp('172.31.255.255')).toBe(true);
      expect(validator.isPrivateIp('192.168.1.50')).toBe(true);
      expect(validator.isPrivateIp('169.254.169.254')).toBe(true);
      expect(validator.isPrivateIp('0.0.0.0')).toBe(true);
      expect(validator.isPrivateIp('100.64.0.1')).toBe(true); // CGNAT
    });

    it('should reject IPv6 loopback, link-local, and ULA addresses', async () => {
      expect(validator.isPrivateIp('::1')).toBe(true);
      expect(validator.isPrivateIp('[::1]')).toBe(true);
      expect(validator.isPrivateIp('fe80::1')).toBe(true);
      expect(validator.isPrivateIp('[fe80::1]')).toBe(true);
      expect(validator.isPrivateIp('fc00::1')).toBe(true);
      expect(validator.isPrivateIp('fd00::1')).toBe(true);
      expect(validator.isPrivateIp('::')).toBe(true);

      await expect(validator.validateUrl('http://[::1]:8080/mcp')).rejects.toThrow(/SSRF bloqueado/);
    });

    it('should reject IPv4-mapped IPv6 bypass vectors', () => {
      expect(validator.isPrivateIp('::ffff:127.0.0.1')).toBe(true);
      expect(validator.isPrivateIp('::ffff:169.254.169.254')).toBe(true);
      expect(validator.isPrivateIp('::ffff:10.0.0.1')).toBe(true);
    });

    it('should allow public IPv4 and IPv6 addresses', () => {
      expect(validator.isPrivateIp('93.184.216.34')).toBe(false); // example.com
      expect(validator.isPrivateIp('8.8.8.8')).toBe(false);        // Google DNS
      expect(validator.isPrivateIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    });
  });

  describe('Host Resolution & Cloud Metadata Protection', () => {
    it('should reject explicit cloud metadata hostnames without DNS resolution', async () => {
      await expect(validator.validateHost('metadata.google.internal')).rejects.toThrow(/metadatos/);
    });

    it('should resolve DNS and reject hosts that map to private IPs', async () => {
      const mockDns = jest.fn().mockResolvedValue(['127.0.0.1']);
      const customValidator = new SsrfValidator({ allowPrivateIp: false, dnsLookup: mockDns });

      await expect(customValidator.validateHost('internal.company.local')).rejects.toThrow(/SSRF bloqueado/);
      expect(mockDns).toHaveBeenCalledWith('internal.company.local');
    });

    it('should resolve DNS and pass hosts that map to public IPs', async () => {
      const mockDns = jest.fn().mockResolvedValue(['140.82.121.4']);
      const customValidator = new SsrfValidator({ allowPrivateIp: false, dnsLookup: mockDns });

      await expect(customValidator.validateHost('api.github.com')).resolves.not.toThrow();
    });

    it('should block loopback even when allowPrivateIp is true (hardened)', async () => {
      // v5.0: loopback/IMDS se bloquean SIEMPRE, incluso con allowPrivateIp
      const customValidator = new SsrfValidator({ allowPrivateIp: true });
      await expect(customValidator.validateHost('127.0.0.1')).rejects.toThrow(/SSRF bloqueado/);
    });

    it('should allow RFC1918 only when allowVpcInternal is enabled', async () => {
      const strictValidator = new SsrfValidator({ allowPrivateIp: false });
      await expect(strictValidator.validateHost('10.0.0.1')).rejects.toThrow(/SSRF bloqueado/);
      await expect(strictValidator.validateHost('192.168.1.1')).rejects.toThrow(/SSRF bloqueado/);

      const vpcValidator = new SsrfValidator({ allowPrivateIp: false, allowVpcInternal: true });
      await expect(vpcValidator.validateHost('10.0.0.1')).resolves.not.toThrow();
      await expect(vpcValidator.validateHost('172.16.0.5')).resolves.not.toThrow();
      await expect(vpcValidator.validateHost('192.168.1.1')).resolves.not.toThrow();

      // Pero nunca loopback/IMDS, aunque allowVpcInternal esté activo
      await expect(vpcValidator.validateHost('127.0.0.1')).rejects.toThrow(/SSRF bloqueado/);
      await expect(vpcValidator.validateHost('169.254.169.254')).rejects.toThrow(/SSRF bloqueado/);
    });
  });
});
