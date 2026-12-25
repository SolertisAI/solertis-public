import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderTextWithStrong } from "./renderTextWithStrong";

describe("renderTextWithStrong", () => {
  it("renders plain text without tags", () => {
    const { container } = render(<p>{renderTextWithStrong("Texto plano sin etiquetas.")}</p>);

    expect(container.textContent).toBe("Texto plano sin etiquetas.");
    expect(container.querySelectorAll("strong")).toHaveLength(0);
  });

  it("renders one or more strong tags including uppercase and newlines", () => {
    const input =
      "Inicio <strong>negrita 1</strong> medio <STRONG>linea 1\nlinea 2</STRONG> fin.";
    const { container } = render(<p>{renderTextWithStrong(input)}</p>);

    const strongElements = container.querySelectorAll("strong");
    expect(strongElements).toHaveLength(2);
    expect(strongElements[0].textContent).toBe("negrita 1");
    expect(strongElements[1].textContent).toBe("linea 1\nlinea 2");
    expect(container.textContent).toBe("Inicio negrita 1 medio linea 1\nlinea 2 fin.");
  });

  it("renders XSS payloads as literal text without creating script or img elements", () => {
    const xssInput =
      "Seguro <strong>ok</strong> <script>alert(1)</script> y <img src=x onerror=alert(1)>";
    const { container } = render(<p>{renderTextWithStrong(xssInput)}</p>);

    expect(container.querySelectorAll("script")).toHaveLength(0);
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelectorAll("strong")).toHaveLength(1);
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});
