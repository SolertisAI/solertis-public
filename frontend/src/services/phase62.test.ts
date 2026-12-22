import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  verifyAdminSession,
  updateTreasury,
} from "./adminService";
import { notificationService } from "./notificationService";
import { paypalService } from "./paypalService";
import { utilityService } from "./utilityService";
import { ragService } from "./ragService";
import { ApiRequestError, JWT_STORAGE_KEY, apiRequest, setJwt } from "./apiClient";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "application/json" : null,
    },
    json: async () => body,
  };
}

function sseResponse(chunks: string[]) {
  const encoder = new TextEncoder();
  let idx = 0;
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "text/event-stream" : null,
    },
    body: {
      getReader: () => ({
        read: async () => {
          if (idx >= chunks.length) {
            return { done: true, value: undefined };
          }
          const value = encoder.encode(chunks[idx++]);
          return { done: false, value };
        },
        releaseLock: () => {},
      }),
    },
  };
}

describe("Phase 6.2 Frontend Services", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => (key === JWT_STORAGE_KEY ? "jwt-abc" : null)),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    vi.stubGlobal("sessionStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    setJwt("jwt-abc");
  });

  afterEach(() => {
    setJwt(null);
    vi.unstubAllGlobals();
  });

  describe("Admin JWT, MFA & Optimistic Locking", () => {
    it("verifies admin session via JWT and returns active role without legacy password header", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          role: "AUDITOR",
          email: "auditor@solertis.io",
          userId: "user-auditor-1",
        }),
      );

      const res = await verifyAdminSession();
      expect(res).toEqual({
        success: true,
        role: "AUDITOR",
        email: "auditor@solertis.io",
        userId: "user-auditor-1",
        message: undefined,
      });
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toContain("/admin/auth/verify");
      expect(init.headers["Authorization"]).toBe("Bearer jwt-abc");
      const legacyHeader = ["x", "admin", "password"].join("-");
      expect(init.headers[legacyHeader]).toBeUndefined();
    });

    it("propagates 403 MFA_REQUIRED from verifyAdminSession as ApiRequestError", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(
          {
            error: "MFA required for admin access",
            code: "MFA_REQUIRED",
            statusCode: 403,
          },
          403,
        ),
      );

      await expect(verifyAdminSession()).rejects.toMatchObject({
        name: "ApiRequestError",
        statusCode: 403,
        code: "MFA_REQUIRED",
      });
    });

    it("never injects legacy admin password header from sessionStorage on /admin routes", async () => {
      vi.stubGlobal("sessionStorage", {
        getItem: vi.fn((key: string) => (key === "admin_pass" ? "stale-secret" : null)),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      });
      fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));

      await apiRequest("/admin/dashboard");

      const [, init] = fetchMock.mock.calls[0];
      const legacyHeader = ["x", "admin", "password"].join("-");
      expect(init.headers[legacyHeader]).toBeUndefined();
      expect(init.headers["Authorization"]).toBe("Bearer jwt-abc");
    });

    it("sends expected_version on updateTreasury and preserves 409 Conflict statusCode", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(
          { error: "Version mismatch", code: "VERSION_CONFLICT", current_version: 5 },
          409,
        ),
      );

      await expect(updateTreasury(50000, 4)).rejects.toMatchObject({
        statusCode: 409,
        code: "VERSION_CONFLICT",
        currentVersion: 5,
      });

      const [, init] = fetchMock.mock.calls[0];
      expect(JSON.parse(init.body)).toEqual({
        cash_balance_cents: 50000,
        expected_version: 4,
      });
    });
  });

  describe("Chat SSE Streaming & Multi-turn Sessions", () => {
    it("streams incremental tokens from text/event-stream and resolves complete payload", async () => {
      fetchMock.mockResolvedValueOnce(
        sseResponse([
          ": ping\n\n",
          'event: token\ndata: {"token":"Hola "}\n\n',
          'event: token\ndata: {"token":"mundo"}\n\n',
          'event: complete\ndata: {"message":"Inferencia exitosa.","data":{"answer":"Hola mundo","session_id":"sess-42"}}\n\n',
          "data: [DONE]\n\n",
        ]),
      );

      const tokens: string[] = [];
      const res = await ragService.chatStream(
        "rag-1",
        { message: "Hola", persist_session: true },
        { onToken: (tok) => tokens.push(tok) },
      );

      expect(tokens).toEqual(["Hola ", "mundo"]);
      expect(res.data.answer).toBe("Hola mundo");
      expect(res.data.session_id).toBe("sess-42");

      const [, init] = fetchMock.mock.calls[0];
      expect(init.headers["Accept"]).toContain("text/event-stream");
      expect(init.headers["X-Idempotency-Key"]).toBeTruthy();
      expect(JSON.parse(init.body)).toMatchObject({
        message: "Hola",
        rag_id: "rag-1",
        stream: true,
        persist_session: true,
      });
    });

    it("falls back cleanly when server returns application/json", async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          message: "Inferencia exitosa.",
          data: { answer: "Respuesta JSON", session_id: "sess-99" },
        }),
      );

      const tokens: string[] = [];
      const res = await ragService.chatStream(
        "rag-1",
        { message: "Test" },
        { onToken: (tok) => tokens.push(tok) },
      );

      expect(tokens).toEqual(["Respuesta JSON"]);
      expect(res.data.session_id).toBe("sess-99");
    });

    it("throws ApiRequestError when SSE emits event: error", async () => {
      fetchMock.mockResolvedValueOnce(
        sseResponse([
          'event: error\ndata: {"error":"Inference failed","statusCode":502}\n\n',
        ]),
      );

      await expect(
        ragService.chatStream("rag-1", { message: "Boom" }),
      ).rejects.toBeInstanceOf(ApiRequestError);
    });

    it("lists chat sessions and loads persistent session messages", async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ data: [{ id: "sess-1", rag_id: "rag-1", title: "Session 1" }] }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            session: { id: "sess-1", rag_id: "rag-1", user_id: "u-1" },
            data: [{ id: "m-1", role: "user", content: "Hi" }],
          }),
        );

      const sessions = await ragService.listChatSessions("rag-1");
      expect(sessions).toHaveLength(1);
      expect(sessions[0].id).toBe("sess-1");

      const history = await ragService.getChatSessionMessages("rag-1", "sess-1");
      expect(history.session.id).toBe("sess-1");
      expect(history.messages).toHaveLength(1);
    });
  });

  describe("In-App Notifications", () => {
    it("fetches notifications, computes unreadCount, and marks read", async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            data: [
              { id: "n1", user_id: "u1", title: "Payout", message: "+10", type: "payout", read_at: null, created_at: "2026-01-01T00:00:00Z" },
              { id: "n2", user_id: "u1", title: "Old", message: "done", type: "info", read_at: "2026-01-01T01:00:00Z", created_at: "2026-01-01T00:00:00Z" },
            ],
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ data: { id: "n1", read_at: "2026-01-02T00:00:00Z" } }))
        .mockResolvedValueOnce(jsonResponse({ success: true }));

      const list = await notificationService.getNotifications({ limit: 10 });
      expect(list.notifications).toHaveLength(2);
      expect(list.unreadCount).toBe(1);

      await notificationService.markAsRead("n1");
      expect(fetchMock.mock.calls[1][0]).toContain("/notifications/n1/read");
      expect(fetchMock.mock.calls[1][1].method).toBe("PATCH");

      await notificationService.markAllAsRead();
      expect(fetchMock.mock.calls[2][0]).toContain("/notifications/read-all");
      expect(fetchMock.mock.calls[2][1].method).toBe("PATCH");
    });
  });

  describe("X-Idempotency-Key Propagation", () => {
    it("propagates X-Idempotency-Key across PayPal, Edge AI ingest, Campaign settle, and Utility mutations", async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ data: { success: true, capturedAmount: 10 } }))
        .mockResolvedValueOnce(jsonResponse({ data: { chunksProcessed: 1, nodesCreated: 1, deduplicated: false, deduplicatedCount: 0, sourceId: "src-1" } }))
        .mockResolvedValueOnce(jsonResponse({ data: { settled: true } }))
        .mockResolvedValueOnce(jsonResponse({ data: { id: "d1" } }))
        .mockResolvedValueOnce(jsonResponse({ data: { id: "d2" } }))
        .mockResolvedValueOnce(jsonResponse({ data: { id: "d3" } }));

      await paypalService.captureOrder("order-1");
      await ragService.ingestEdgeChunks("rag-1", {
        sourceId: "src-1",
        fileName: "doc.txt",
        expected_dimension: 384,
        chunks: [{ content: "hello", content_hash: "a".repeat(64), embedding: [0.1, 0.2] }],
      });
      await ragService.settleCampaign("camp-1");
      await utilityService.approveSuggestion("rag-1", "d1");
      await utilityService.applyPrune("rag-1", "d2");
      await utilityService.undo("rag-1", "d3");

      expect(fetchMock).toHaveBeenCalledTimes(6);
      for (const [, init] of fetchMock.mock.calls) {
        expect(init.credentials).toBe("include");
        expect(typeof init.headers["X-Idempotency-Key"]).toBe("string");
        expect(init.headers["X-Idempotency-Key"].length).toBeGreaterThanOrEqual(32);
      }
    });
  });
});
