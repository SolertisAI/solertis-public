import { describe, it, expect, vi, beforeEach } from "vitest";
import { ragService } from "./ragService";
import { apiRequest, generateIdempotencyKey } from "./apiClient";

// Mock del modulo apiClient
vi.mock("./apiClient", () => ({
    apiRequest: vi.fn(),
    generateIdempotencyKey: vi.fn(() => "mock-idem-key-12345678901234567890"),
}));

// Mock del modulo supabaseClient para evitar inicializaciones reales sin env variables
vi.mock("@/lib/supabaseClient", () => ({
    supabase: {
        from: vi.fn(),
    },
}));

vi.mock("@supabase/supabase-js", () => ({
    createClient: vi.fn(() => ({
        from: vi.fn(),
    })),
}));

describe("ragService", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("should fetch dashboard RAGs via GET /rags/dashboard", async () => {
        const mockDashboard = { onlineCount: 5 };
        vi.mocked(apiRequest).mockResolvedValueOnce(mockDashboard);

        const result = await ragService.dashboard();
        expect(result).toEqual(mockDashboard);
        expect(apiRequest).toHaveBeenCalledWith("/rags/dashboard");
    });

    it("should fetch top-competitions with limit query param", async () => {
        vi.mocked(apiRequest).mockResolvedValueOnce([]);
        await ragService.getTopCompetitions(10);
        expect(apiRequest).toHaveBeenCalledWith("/rags/top-competitions?limit=10");
    });

    it("should fetch top-trending with limit query param", async () => {
        vi.mocked(apiRequest).mockResolvedValueOnce([]);
        await ragService.getTopTrending(5);
        expect(apiRequest).toHaveBeenCalledWith("/rags/top-trending?limit=5");
    });

    it("should get RAG by id and extract data property", async () => {
        const mockRag = { id: "rag-123", title: "Test RAG" };
        vi.mocked(apiRequest).mockResolvedValueOnce({ data: mockRag });

        const result = await ragService.getById("rag-123");
        expect(result).toEqual(mockRag);
        expect(apiRequest).toHaveBeenCalledWith("/rags/rag-123");
    });

    it("should delete RAG by id via DELETE /rags/:id", async () => {
        vi.mocked(apiRequest).mockResolvedValueOnce({ success: true });
        await ragService.delete("rag-123");
        expect(apiRequest).toHaveBeenCalledWith("/rags/rag-123", { method: "DELETE" });
    });

    it("should update status via PATCH /rags/:id/status", async () => {
        vi.mocked(apiRequest).mockResolvedValueOnce({ success: true });
        await ragService.updateStatus("rag-123", "degraded");
        expect(apiRequest).toHaveBeenCalledWith("/rags/rag-123/status", {
            method: "PATCH",
            body: { status: "degraded" },
        });
    });

    it("should update top-k via PATCH /rags/:id/top-k", async () => {
        vi.mocked(apiRequest).mockResolvedValueOnce({ success: true });
        await ragService.updateTopK("rag-123", 10);
        expect(apiRequest).toHaveBeenCalledWith("/rags/rag-123/top-k", {
            method: "PATCH",
            body: { topK: 10 },
        });
    });

    it("should update pricing via PATCH /rags/:id/pricing", async () => {
        vi.mocked(apiRequest).mockResolvedValueOnce({ success: true });
        await ragService.updatePricing("rag-123", "paid", 0.05);
        expect(apiRequest).toHaveBeenCalledWith("/rags/rag-123/pricing", {
            method: "PATCH",
            body: { pricingModel: "paid", pricePerCall: 0.05 },
        });
    });

    it("should create new RAG via POST /rags", async () => {
        const mockForm = { title: "New RAG", db_engine: "Neo4j" } as any;
        const mockResponse = { message: "Created", data: { rag: { id: "new-id" }, config: {} } };
        vi.mocked(apiRequest).mockResolvedValueOnce(mockResponse);

        const result = await ragService.create(mockForm);
        expect(result).toEqual(mockResponse);
        expect(apiRequest).toHaveBeenCalledWith("/rags", { method: "POST", body: mockForm, timeoutMs: 60000 });
    });

    it("should ingest Edge AI chunks via POST /rags/:id/ingest/edge-chunks with X-Idempotency-Key", async () => {
        const mockResponse = {
            message: "Chunks de Edge AI procesados exitosamente.",
            data: {
                chunksProcessed: 1,
                nodesCreated: 1,
                deduplicated: false,
                deduplicatedCount: 0,
                sourceId: "edge-src-1",
            },
        };
        vi.mocked(apiRequest).mockResolvedValueOnce(mockResponse);

        const payload = {
            sourceId: "edge-src-1",
            fileName: "guide.md",
            expected_dimension: 384,
            chunks: [
                {
                    chunkId: "edge-src-1_chunk_0",
                    content: "Edge AI test chunk",
                    content_hash: "a".repeat(64),
                    embedding: [0.25, 0.75],
                },
            ],
        };

        const result = await ragService.ingestEdgeChunks("rag-123", payload, "custom-idem-key");
        expect(result).toEqual(mockResponse);
        expect(apiRequest).toHaveBeenCalledWith("/rags/rag-123/ingest/edge-chunks", {
            method: "POST",
            body: { ...payload, idempotencyKey: "custom-idem-key" },
            headers: { "X-Idempotency-Key": "custom-idem-key" },
            timeoutMs: 60000,
        });
    });
});
