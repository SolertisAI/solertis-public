import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  requestLoginFromGuest: vi.fn(),
  closeGuestAuthPrompt: vi.fn(),
  useAuth: vi.fn(),
  usePathname: vi.fn(),
}));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => mocks.useAuth(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.usePathname(),
}));

vi.mock("@/context/LanguageContext", () => ({
  useLanguage: () => ({
    lang: "es",
    setLang: () => {},
    t: (k: string) => k,
    allowedLangs: ["es", "en", "zh", "pt"],
  }),
}));

import { GuestAuthModal } from "./GuestAuthModal";

describe("GuestAuthModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useAuth.mockReturnValue({
      guestPromptReason: null,
      closeGuestAuthPrompt: mocks.closeGuestAuthPrompt,
      requestLoginFromGuest: mocks.requestLoginFromGuest,
    });
    mocks.usePathname.mockReturnValue("/rag/abc");
  });

  it("no renderiza cuando guestPromptReason es null", () => {
    const { container } = render(<GuestAuthModal />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renderiza el motivo contextual y preserva returnTo al pulsar crear cuenta", () => {
    mocks.useAuth.mockReturnValue({
      guestPromptReason: "guest.reason.star",
      closeGuestAuthPrompt: mocks.closeGuestAuthPrompt,
      requestLoginFromGuest: mocks.requestLoginFromGuest,
    });

    render(<GuestAuthModal />);

    expect(screen.getByText("guest.reason.star")).toBeTruthy();
    fireEvent.click(screen.getByText("guest.modal.createAccount"));
    expect(mocks.requestLoginFromGuest).toHaveBeenCalledWith("/rag/abc");
  });

  it("cierra al pulsar 'Seguir explorando'", () => {
    mocks.useAuth.mockReturnValue({
      guestPromptReason: "guest.reason.chat",
      closeGuestAuthPrompt: mocks.closeGuestAuthPrompt,
      requestLoginFromGuest: mocks.requestLoginFromGuest,
    });

    render(<GuestAuthModal />);

    fireEvent.click(screen.getByText("guest.modal.keepExploring"));
    expect(mocks.closeGuestAuthPrompt).toHaveBeenCalled();
  });
});
