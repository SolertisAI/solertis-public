import { describe, it, expect } from "vitest";
import nextConfig from "../../next.config";

type HeaderEntry = { source: string; headers: { key: string; value: string }[] };

async function getCspValue(): Promise<string> {
  const headersFn = (nextConfig as { headers?: () => Promise<HeaderEntry[]> })
    .headers;
  expect(headersFn).toBeDefined();

  const entries = await headersFn!();
  const csp = entries
    .flatMap((entry) => entry.headers)
    .find((h) => h.key === "Content-Security-Policy");

  expect(csp).toBeDefined();
  return csp!.value;
}

function directive(csp: string, name: string): string {
  const match = csp.match(new RegExp(`${name} ([^;]+)`));
  return match ? match[1].trim() : "";
}

describe("Content-Security-Policy (next.config.ts)", () => {
  it("exposes a CSP header for all routes", async () => {
    const csp = await getCspValue();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("img-src");
  });

  it("allows avatar images from DiceBear (fallback)", async () => {
    const imgSrc = directive(await getCspValue(), "img-src");
    expect(imgSrc).toContain("https://api.dicebear.com");
  });

  it("allows avatar images from Supabase Storage (uploaded photos)", async () => {
    const imgSrc = directive(await getCspValue(), "img-src");
    expect(imgSrc).toContain("https://*.supabase.co");
  });

  it("keeps security-critical directives intact", async () => {
    const csp = await getCspValue();
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
  });

  it("allows HuggingFace and jsDelivr CDN origins for Edge AI WASM/models (DT6)", async () => {
    const csp = await getCspValue();
    const connectSrc = directive(csp, "connect-src");
    const scriptSrc = directive(csp, "script-src");
    const workerSrc = directive(csp, "worker-src");

    expect(connectSrc).toContain("https://huggingface.co");
    expect(connectSrc).toContain("https://*.hf.co");
    expect(connectSrc).toContain("https://*.huggingface.co");
    expect(connectSrc).toContain("https://cdn.jsdelivr.net");
    expect(scriptSrc).toContain("'wasm-unsafe-eval'");
    expect(workerSrc).toContain("blob:");
  });

  it("allows HaveIBeenPwned k-anonymity range API for signup password checks (DT29)", async () => {
    const connectSrc = directive(await getCspValue(), "connect-src");
    expect(connectSrc).toContain("https://api.pwnedpasswords.com");
  });
});
