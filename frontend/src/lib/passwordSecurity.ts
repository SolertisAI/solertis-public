/**
 * Mitigación compensatoria DT29 ($0, plan Supabase Free):
 * - Política mínima de fortaleza en registro (>= 8 chars, al menos 1 letra y 1 dígito).
 * - Verificación k-anonymity SHA-1 contra HaveIBeenPwned Pwned Passwords API v3:
 *   la contraseña en claro y el hash completo jamás abandonan el navegador; solo
 *   se envían los primeros 5 caracteres hex del SHA-1 con header `Add-Padding: true`.
 * - Fail-open acotado (2.5s) para que una indisponibilidad externa nunca bloquee el registro.
 */

export const MIN_PASSWORD_LENGTH = 8;
export const HIBP_RANGE_ENDPOINT = "https://api.pwnedpasswords.com/range/";
const DEFAULT_HIBP_TIMEOUT_MS = 2500;

export type PasswordStrengthReason = "too_short" | "missing_letter" | "missing_digit";

export interface PasswordStrengthResult {
  valid: boolean;
  reason?: PasswordStrengthReason;
}

export interface LeakedPasswordCheckResult {
  compromised: boolean;
  breachCount: number;
  skipped?: boolean;
}

export interface LeakedPasswordCheckOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function validatePasswordStrength(password: string): PasswordStrengthResult {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, reason: "too_short" };
  }
  if (!/[A-Za-z]/.test(password)) {
    return { valid: false, reason: "missing_letter" };
  }
  if (!/\d/.test(password)) {
    return { valid: false, reason: "missing_digit" };
  }
  return { valid: true };
}

export async function sha1HexUpper(input: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto subtle API unavailable");
  }
  const encoded = new TextEncoder().encode(input);
  const digestBuffer = await subtle.digest("SHA-1", encoded);
  const bytes = new Uint8Array(digestBuffer);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

export async function checkLeakedPasswordKAnonymity(
  password: string,
  options: LeakedPasswordCheckOptions = {}
): Promise<LeakedPasswordCheckResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function" || !password) {
    return { compromised: false, breachCount: 0, skipped: true };
  }

  let hash: string;
  try {
    hash = await sha1HexUpper(password);
  } catch {
    return { compromised: false, breachCount: 0, skipped: true };
  }

  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  const timeoutMs = options.timeoutMs ?? DEFAULT_HIBP_TIMEOUT_MS;

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const response = await fetchFn(`${HIBP_RANGE_ENDPOINT}${prefix}`, {
      method: "GET",
      headers: {
        "Add-Padding": "true",
      },
      signal: controller?.signal,
    });

    if (!response.ok) {
      return { compromised: false, breachCount: 0, skipped: true };
    }

    const body = await response.text();
    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const sepIdx = line.indexOf(":");
      if (sepIdx === -1) continue;

      const candidateSuffix = line.slice(0, sepIdx).trim().toUpperCase();
      if (candidateSuffix !== suffix) continue;

      const count = Number.parseInt(line.slice(sepIdx + 1).trim(), 10);
      if (Number.isFinite(count) && count > 0) {
        return { compromised: true, breachCount: count };
      }
      // count === 0 corresponde a relleno `Add-Padding: true`
      return { compromised: false, breachCount: 0 };
    }

    return { compromised: false, breachCount: 0 };
  } catch {
    return { compromised: false, breachCount: 0, skipped: true };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
