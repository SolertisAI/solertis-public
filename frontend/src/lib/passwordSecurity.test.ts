import { describe, it, expect, vi } from "vitest";
import {
  validatePasswordStrength,
  sha1HexUpper,
  checkLeakedPasswordKAnonymity,
} from "./passwordSecurity";

describe("passwordSecurity (DT29 compensating control)", () => {
  it("rechaza contraseñas menores a 8 caracteres, sin letras o sin dígitos", () => {
    expect(validatePasswordStrength("Abc123")).toEqual({
      valid: false,
      reason: "too_short",
    });
    expect(validatePasswordStrength("12345678")).toEqual({
      valid: false,
      reason: "missing_letter",
    });
    expect(validatePasswordStrength("OnlyLetters")).toEqual({
      valid: false,
      reason: "missing_digit",
    });
    expect(validatePasswordStrength("Solertis2026!")).toEqual({
      valid: true,
    });
  });

  it("calcula SHA-1 hex en mayúsculas correctamente (vector estándar)", async () => {
    // SHA-1("password1") = E38AD214943DAAD1D64C102FAEC29DE4AFE9DA3D
    const hash = await sha1HexUpper("password1");
    expect(hash).toBe("E38AD214943DAAD1D64C102FAEC29DE4AFE9DA3D");
  });

  it("envía solo el prefijo de 5 chars con Add-Padding: true y detecta contraseñas filtradas", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () =>
        [
          "00000000000000000000000000000000000:0",
          "214943DAAD1D64C102FAEC29DE4AFE9DA3D:2412345",
          "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF:3",
        ].join("\r\n"),
    });

    const result = await checkLeakedPasswordKAnonymity("password1", {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = mockFetch.mock.calls[0];
    expect(calledUrl).toBe("https://api.pwnedpasswords.com/range/E38AD");
    expect(calledUrl).not.toContain("password1");
    expect(calledUrl).not.toContain("214943DAAD1D64C102FAEC29DE4AFE9DA3D");
    expect(calledInit.headers).toEqual({ "Add-Padding": "true" });
    expect(result).toEqual({ compromised: true, breachCount: 2412345 });
  });

  it("ignora entradas de padding (count === 0) y acepta contraseñas no filtradas", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "214943DAAD1D64C102FAEC29DE4AFE9DA3D:0\n",
    });

    const result = await checkLeakedPasswordKAnonymity("password1", {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(result).toEqual({ compromised: false, breachCount: 0 });
  });

  it("aplica fail-open limpio cuando la API de HIBP devuelve error HTTP o falla la red", async () => {
    const httpErrFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => "Service Unavailable",
    });
    expect(
      await checkLeakedPasswordKAnonymity("Solertis2026!", {
        fetchImpl: httpErrFetch as unknown as typeof fetch,
      })
    ).toEqual({ compromised: false, breachCount: 0, skipped: true });

    const netErrFetch = vi.fn().mockRejectedValue(new Error("Network down"));
    expect(
      await checkLeakedPasswordKAnonymity("Solertis2026!", {
        fetchImpl: netErrFetch as unknown as typeof fetch,
      })
    ).toEqual({ compromised: false, breachCount: 0, skipped: true });
  });
});
