import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
}));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => mocks.useAuth(),
}));

import { useGuestGuard } from "./useGuestGuard";

describe("useGuestGuard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("con user autenticado: requireAuth devuelve true y no abre el modal", () => {
    const openGuestAuthPrompt = vi.fn();
    mocks.useAuth.mockReturnValue({ user: { id: "u1" }, loading: false, openGuestAuthPrompt });

    const { result } = renderHook(() => useGuestGuard());

    expect(result.current.isGuest).toBe(false);
    expect(result.current.requireAuth("guest.reason.star")).toBe(true);
    expect(openGuestAuthPrompt).not.toHaveBeenCalled();
  });

  it("sin user: requireAuth devuelve false y abre el modal con la razón", () => {
    const openGuestAuthPrompt = vi.fn();
    mocks.useAuth.mockReturnValue({ user: null, loading: false, openGuestAuthPrompt });

    const { result } = renderHook(() => useGuestGuard());

    expect(result.current.isGuest).toBe(true);
    expect(result.current.requireAuth("guest.reason.star")).toBe(false);
    expect(openGuestAuthPrompt).toHaveBeenCalledWith("guest.reason.star");
  });

  it("mientras loading, isGuest es false aunque user sea null (no degrada sesión en resolución)", () => {
    const openGuestAuthPrompt = vi.fn();
    mocks.useAuth.mockReturnValue({ user: null, loading: true, openGuestAuthPrompt });

    const { result } = renderHook(() => useGuestGuard());

    expect(result.current.loading).toBe(true);
    expect(result.current.isGuest).toBe(false);
  });
});
