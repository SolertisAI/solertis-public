import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_FORM, type CreateRagForm } from "@/data/create-rag";
import type { RagNetwork } from "@/data/rags";

const authMocks = vi.hoisted(() => ({
  onAuthStateChangeCb: null as null | ((event: string, session: unknown) => Promise<void> | void),
  unsubscribe: vi.fn(),
  routerPush: vi.fn(),
  getSession: vi.fn(),
  signOut: vi.fn(),
  clearAuthSession: vi.fn(),
  syncAuthSession: vi.fn(),
  setJwt: vi.fn(),
  isGuest: false,
  requireAuth: vi.fn(() => true),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: authMocks.routerPush }),
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: () => authMocks.getSession(),
      onAuthStateChange: (cb: (event: string, session: unknown) => Promise<void> | void) => {
        authMocks.onAuthStateChangeCb = cb;
        return { data: { subscription: { unsubscribe: authMocks.unsubscribe } } };
      },
      signOut: () => authMocks.signOut(),
    },
  },
}));

vi.mock("@/services/apiClient", () => ({
  setJwt: (...args: unknown[]) => authMocks.setJwt(...args),
  syncAuthSession: (...args: unknown[]) => authMocks.syncAuthSession(...args),
  clearAuthSession: (...args: unknown[]) => authMocks.clearAuthSession(...args),
  ApiRequestError: class ApiRequestError extends Error {
    statusCode: number;
    constructor(message: string, statusCode = 500) {
      super(message);
      this.statusCode = statusCode;
    }
  },
}));

vi.mock("@/services/authService", () => ({
  authService: {
    me: vi.fn().mockResolvedValue(null),
    createProfile: vi.fn(),
  },
}));

vi.mock("@/hooks/useStarStatus", () => ({
  useStarStatus: (_id: string, stars = 0) => ({
    starred: false,
    starCount: stars,
    starLoading: false,
    toggleStar: vi.fn(),
  }),
}));

vi.mock("@/hooks/useGuestGuard", () => ({
  useGuestGuard: () => ({
    isGuest: authMocks.isGuest,
    requireAuth: authMocks.requireAuth,
    loading: false,
  }),
}));

import {
  CreateRagProvider,
  useCreateRag,
  stripSecretsFromCreateForm,
} from "./CreateRagContext";
import { AuthProvider, purgeClientStorageOnSignOut } from "./AuthContext";
import { useChat } from "@/components/openrag/chat/useChat";

const STORAGE_KEY = "solertis.create_form";

function buildSensitiveForm(): CreateRagForm {
  return {
    ...DEFAULT_FORM,
    name: "RAG Jurídico Público",
    shortDescription: "Asistente para consulta normativa",
    tags: ["legal", "normativa"],
    neo4jUrl: "neo4j+s://example.databases.neo4j.io",
    neo4jPassword: "secret-pass-test",
    pineconeApiKey: "test-key-value-pinecone",
    inferenceModel: {
      provider: "openai",
      model: "gpt-4o-mini",
      temperature: 0.2,
      apiKey: "test-key-value-inference",
    },
    ingestionModel: {
      provider: "deepseek",
      model: "deepseek-chat",
      temperature: 0,
      apiKey: "test-key-value-ingestion",
    },
    embeddingModel: {
      provider: "gemini",
      model: "gemini-embedding-001",
      temperature: 0,
      apiKey: "test-key-value-embedding",
      dimensions: 768,
    },
    judgeModel: {
      id: "judge-1",
      provider: "deepseek",
      modelName: "deepseek-chat",
      apiKey: "test-key-value-judge",
    },
    evaluationModels: [
      {
        id: "eval-1",
        provider: "claude",
        modelName: "claude-3-5-sonnet-20241022",
        apiKey: "test-key-value-eval",
      },
    ],
    tools: [
      {
        id: "tool-1",
        name: "Consulta BOE",
        mcpUrl: "https://mcp.example.org/boe",
        headers: "bearer-demo-hdr",
        description: "Busca normativa oficial",
      },
    ],
    sqlSources: [
      {
        id: "sql-1",
        name: "Catálogo Leyes",
        description: "Base relacional",
        concepts: "ley, articulo",
        host: "db.example.org",
        port: "5432",
        database: "leyes",
        username: "readonly_user",
        password: "secret-pass-test-sql",
        dbType: "postgresql",
        tablesToIngest: "public.normas",
        columnMapping: "",
      },
    ],
  };
}

function buildAgnosticNode(id = "node-agnostic-1"): RagNetwork {
  return {
    id,
    name: "Agnostic RAG",
    shortDescription: "Test node",
    stars: 0,
    inferenceModel: "agnostic",
    advancedModels: {
      inferenceModel: {
        provider: "agnostic",
        model: "Agnostic",
        temperature: 0.3,
      },
    },
  } as unknown as RagNetwork;
}

describe("CreateRagContext — D04 Opción A (cero secretos en Web Storage)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    authMocks.isGuest = false;
    authMocks.onAuthStateChangeCb = null;
    authMocks.getSession.mockResolvedValue({ data: { session: null } });
    authMocks.signOut.mockResolvedValue({ error: null });
    authMocks.clearAuthSession.mockResolvedValue(undefined);
    authMocks.syncAuthSession.mockResolvedValue(undefined);
  });

  it("stripSecretsFromCreateForm limpia todas las API keys, passwords y headers dejando strings vacíos y preserva metadatos no sensibles", () => {
    const input = buildSensitiveForm();
    const sanitized = stripSecretsFromCreateForm(input);

    // Secretos -> ""
    expect(sanitized.neo4jPassword).toBe("");
    expect(sanitized.pineconeApiKey).toBe("");
    expect(sanitized.inferenceModel.apiKey).toBe("");
    expect(sanitized.ingestionModel.apiKey).toBe("");
    expect(sanitized.embeddingModel.apiKey).toBe("");
    expect(sanitized.judgeModel.apiKey).toBe("");
    expect(sanitized.evaluationModels[0].apiKey).toBe("");
    expect(sanitized.sqlSources[0].password).toBe("");
    expect(sanitized.tools[0].headers).toBe("");
    expect(typeof sanitized.tools[0].headers).toBe("string");

    // Campos no sensibles preservados
    expect(sanitized.name).toBe("RAG Jurídico Público");
    expect(sanitized.shortDescription).toBe("Asistente para consulta normativa");
    expect(sanitized.tags).toEqual(["legal", "normativa"]);
    expect(sanitized.tools[0].name).toBe("Consulta BOE");
    expect(sanitized.tools[0].mcpUrl).toBe("https://mcp.example.org/boe");
    expect(sanitized.neo4jUrl).toBe("neo4j+s://example.databases.neo4j.io");
    expect(sanitized.sqlSources[0].host).toBe("db.example.org");
  });

  it("CreateRagProvider persiste metadatos no sensibles y nunca escribe secretos en localStorage", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <CreateRagProvider>{children}</CreateRagProvider>
    );
    const { result } = renderHook(() => useCreateRag(), { wrapper });

    act(() => {
      result.current.setForm(buildSensitiveForm());
    });

    await waitFor(() => {
      const saved = localStorage.getItem(STORAGE_KEY);
      expect(saved).not.toBeNull();
      const parsed = JSON.parse(saved as string);
      expect(parsed.name).toBe("RAG Jurídico Público");
    });

    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) as string);
    expect(parsed.neo4jPassword).toBe("");
    expect(parsed.pineconeApiKey).toBe("");
    expect(parsed.inferenceModel.apiKey).toBe("");
    expect(parsed.ingestionModel.apiKey).toBe("");
    expect(parsed.embeddingModel.apiKey).toBe("");
    expect(parsed.judgeModel.apiKey).toBe("");
    expect(parsed.evaluationModels[0].apiKey).toBe("");
    expect(parsed.sqlSources[0].password).toBe("");
    expect(parsed.tools[0].headers).toBe("");
    expect(typeof parsed.tools[0].headers).toBe("string");

    expect(parsed.shortDescription).toBe("Asistente para consulta normativa");
    expect(parsed.tags).toEqual(["legal", "normativa"]);
    expect(parsed.tools[0].name).toBe("Consulta BOE");
    expect(parsed.tools[0].mcpUrl).toBe("https://mcp.example.org/boe");
  });

  it("CreateRagProvider auto-sanea y re-escribe borradores legados con secretos y sqlSources[].connectionString al hidratar", async () => {
    const legacyDraft = {
      ...buildSensitiveForm(),
      sqlSources: [
        {
          ...buildSensitiveForm().sqlSources[0],
          connectionString: "postgresql://user:secret-pass-test@db.example.org:5432/leyes",
          password: "secret-pass-test-legacy",
        },
      ],
      tools: [
        {
          id: "tool-legacy",
          name: "Legacy Tool",
          mcpUrl: "https://mcp.example.org/legacy",
          headers: { Authorization: "bearer-demo-hdr" },
          description: "Legacy object header",
        },
      ],
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(legacyDraft));

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <CreateRagProvider>{children}</CreateRagProvider>
    );
    const { result } = renderHook(() => useCreateRag(), { wrapper });

    expect(result.current.form.name).toBe("RAG Jurídico Público");
    expect(result.current.form.neo4jPassword).toBe("");
    expect(result.current.form.pineconeApiKey).toBe("");
    expect(result.current.form.inferenceModel.apiKey).toBe("");
    expect(result.current.form.sqlSources[0].password).toBe("");
    expect(result.current.form.tools[0].headers).toBe("");
    expect("connectionString" in result.current.form.sqlSources[0]).toBe(false);

    await waitFor(() => {
      const rewritten = JSON.parse(localStorage.getItem(STORAGE_KEY) as string);
      expect(rewritten.neo4jPassword).toBe("");
      expect(rewritten.pineconeApiKey).toBe("");
      expect(rewritten.tools[0].headers).toBe("");
      expect(rewritten.sqlSources[0].password).toBe("");
      expect("connectionString" in rewritten.sqlSources[0]).toBe(false);
      expect(rewritten.tools[0].name).toBe("Legacy Tool");
      expect(rewritten.tools[0].mcpUrl).toBe("https://mcp.example.org/legacy");
    });
  });

  it("useChat conserva provider/model, nunca persiste consumerApiKey y purga apiKey legada al montar", async () => {
    const node = buildAgnosticNode("rag-chat-p13");
    const lsKey = `solertis_consumer_${node.id}`;

    localStorage.setItem(
      lsKey,
      JSON.stringify({ provider: "openai", model: "gpt-4o-mini", apiKey: "secret-val" })
    );

    const { result } = renderHook(() => useChat({ node }));

    expect(result.current.consumerProvider).toBe("openai");
    expect(result.current.consumerModel).toBe("gpt-4o-mini");
    expect(result.current.consumerApiKey).toBe("");

    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem(lsKey) as string);
      expect(persisted).toEqual({ provider: "openai", model: "gpt-4o-mini" });
      expect("apiKey" in persisted).toBe(false);
    });

    act(() => {
      result.current.setConsumerProvider("anthropic");
      result.current.setConsumerModel("claude-3-5-sonnet-20241022");
      result.current.setConsumerApiKey("test-key-value-runtime");
    });

    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem(lsKey) as string);
      expect(persisted).toEqual({
        provider: "anthropic",
        model: "claude-3-5-sonnet-20241022",
      });
      expect("apiKey" in persisted).toBe(false);
    });
    expect(result.current.consumerApiKey).toBe("test-key-value-runtime");
  });

  it("purgeClientStorageOnSignOut limpia solertis.create_* y solertis_consumer_* en localStorage y sessionStorage preservando claves ajenas", () => {
    localStorage.setItem("solertis.create_form", "{}");
    localStorage.setItem("solertis.create_step", "3");
    localStorage.setItem("solertis_consumer_abc", '{"provider":"openai"}');
    localStorage.setItem("theme", "dark");

    sessionStorage.setItem("solertis.create_temp", "1");
    sessionStorage.setItem("solertis_consumer_xyz", '{"provider":"gemini"}');
    sessionStorage.setItem("other_pref", "keep-me");

    purgeClientStorageOnSignOut();

    expect(localStorage.getItem("solertis.create_form")).toBeNull();
    expect(localStorage.getItem("solertis.create_step")).toBeNull();
    expect(localStorage.getItem("solertis_consumer_abc")).toBeNull();
    expect(localStorage.getItem("theme")).toBe("dark");

    expect(sessionStorage.getItem("solertis.create_temp")).toBeNull();
    expect(sessionStorage.getItem("solertis_consumer_xyz")).toBeNull();
    expect(sessionStorage.getItem("other_pref")).toBe("keep-me");
  });

  it("AuthProvider purga solertis.create_* y solertis_consumer_* al recibir evento SIGNED_OUT preservando theme", async () => {
    localStorage.setItem("solertis.create_form", '{"name":"draft"}');
    localStorage.setItem("solertis_consumer_node1", '{"provider":"openai"}');
    localStorage.setItem("theme", "dark");
    sessionStorage.setItem("solertis.create_step", "2");
    sessionStorage.setItem("solertis_consumer_node2", '{"provider":"claude"}');

    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <div>child</div>
        </AuthProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(authMocks.onAuthStateChangeCb).toBeTypeOf("function");
    });

    await act(async () => {
      await authMocks.onAuthStateChangeCb?.("SIGNED_OUT", null);
    });

    expect(localStorage.getItem("solertis.create_form")).toBeNull();
    expect(localStorage.getItem("solertis_consumer_node1")).toBeNull();
    expect(sessionStorage.getItem("solertis.create_step")).toBeNull();
    expect(sessionStorage.getItem("solertis_consumer_node2")).toBeNull();
    expect(localStorage.getItem("theme")).toBe("dark");
  });
});
