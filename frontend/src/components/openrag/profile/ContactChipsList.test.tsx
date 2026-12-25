import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ContactChipsList } from "./ContactChipsList";
import { DEFAULT_PROFILE, type UserProfile } from "@/data/profile";

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    ...DEFAULT_PROFILE,
    email: "user@solertis.io",
    location: "",
    website: "",
    socials: {
      github: "",
      twitter: "",
      linkedin: "",
    },
    ...overrides,
  };
}

describe("ContactChipsList", () => {
  it("renderiza website https://ejemplo.com con target y rel seguros", () => {
    render(<ContactChipsList profile={makeProfile({ website: "https://ejemplo.com" })} />);

    const link = screen.getByRole("link", { name: "https://ejemplo.com" });
    expect(link).toHaveAttribute("href", "https://ejemplo.com/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("acepta esquema en mayúsculas HTTPS://Ejemplo.com", () => {
    render(<ContactChipsList profile={makeProfile({ website: "HTTPS://Ejemplo.com" })} />);

    const link = screen.getByRole("link", { name: "HTTPS://Ejemplo.com" });
    expect(link).toHaveAttribute("href", "https://ejemplo.com/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("renderiza website http://ejemplo.com", () => {
    render(<ContactChipsList profile={makeProfile({ website: "http://ejemplo.com" })} />);

    const link = screen.getByRole("link", { name: "http://ejemplo.com" });
    expect(link).toHaveAttribute("href", "http://ejemplo.com/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://ejemplo.com",
    "https://solertis.io@evil.com",
  ])("no renderiza enlace ni chip malicioso para %s", (maliciousUrl) => {
    render(<ContactChipsList profile={makeProfile({ website: maliciousUrl })} />);

    expect(screen.queryByText(maliciousUrl)).not.toBeInTheDocument();
    const links = screen.queryAllByRole("link");
    expect(links.every((a) => a.getAttribute("href")?.startsWith("mailto:"))).toBe(true);
  });

  it("no renderiza mailto: cuando email está vacío", () => {
    render(<ContactChipsList profile={makeProfile({ email: "" })} />);

    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("sanitiza y encodea el handle de github para evitar path traversal o query injection", () => {
    render(
      <ContactChipsList
        profile={makeProfile({
          email: "",
          socials: { github: "../evil?x=1", twitter: "", linkedin: "" },
        })}
      />,
    );

    const link = screen.getByRole("link", { name: "@../evil?x=1" });
    expect(link).toHaveAttribute("href", "https://github.com/..%2Fevil%3Fx%3D1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});
