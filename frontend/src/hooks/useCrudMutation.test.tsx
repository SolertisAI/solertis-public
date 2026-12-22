import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCrudMutation } from "./useCrudMutation";

// Setup para envolver el hook con QueryClientProvider
const createTestQueryClient = () => {
    return new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
        },
    });
};

const createWrapper = (queryClient: QueryClient) => {
    const Wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    Wrapper.displayName = "QueryClientTestWrapper";
    return Wrapper;
};

describe("useCrudMutation", () => {
    let queryClient: QueryClient;
    const mockMutationFn = vi.fn();
    const mockUpdateCacheFn = vi.fn();
    const mockMapPayloadToOptimistic = vi.fn();
    const mockOnSuccessCallback = vi.fn();
    const mockOnErrorCallback = vi.fn();

    beforeEach(() => {
        queryClient = createTestQueryClient();
        vi.clearAllMocks();
    });

    it("should call mutationFn with correct arguments on mutate", async () => {
        mockMutationFn.mockResolvedValueOnce({ success: true, id: "real-id" });

        const { result } = renderHook(
            () =>
                useCrudMutation({
                    ragId: "rag-123",
                    mutationFn: mockMutationFn,
                    queryKey: ["tools"],
                }),
            { wrapper: createWrapper(queryClient) }
        );

        result.current.mutate({ name: "tool-name" });

        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(mockMutationFn).toHaveBeenCalledWith("rag-123", { name: "tool-name" });
    });

    it("should perform optimistic update and onSuccess cache replacement", async () => {
        const queryKey = ["tools"];
        // Iniciar caché con datos previos
        queryClient.setQueryData(queryKey, [{ id: "1", name: "tool-1" }]);

        mockMutationFn.mockResolvedValueOnce({ data: { id: "real-id", name: "tool-new" } });
        mockMapPayloadToOptimistic.mockImplementation((payload, tempId) => ({
            id: tempId,
            ...payload
        }));
        
        // Mock updateCacheFn para agregar o reemplazar
        mockUpdateCacheFn.mockImplementation((old: any[] = [], item: any, tempId?: string) => {
            if (tempId) {
                // Reemplazar optimista con el real
                return old.map(x => x.id === tempId ? item : x);
            }
            return [...old, item];
        });

        const { result } = renderHook(
            () =>
                useCrudMutation({
                    ragId: "rag-123",
                    mutationFn: mockMutationFn,
                    queryKey,
                    updateCacheFn: mockUpdateCacheFn,
                    mapPayloadToOptimistic: mockMapPayloadToOptimistic,
                    onSuccessCallback: mockOnSuccessCallback,
                }),
            { wrapper: createWrapper(queryClient) }
        );

        result.current.mutate({ name: "tool-new" });

        // Verificar que llamó al actualizador con el optimista en onMutate (esperar de forma asíncrona)
        await waitFor(() => {
            expect(mockMapPayloadToOptimistic).toHaveBeenCalledWith({ name: "tool-new" }, expect.stringContaining("temp-"));
        });
        
        await waitFor(() => expect(result.current.isSuccess).toBe(true));

        // Verificar reemplazo onSuccess con el id definitivo del servidor
        const cacheData = queryClient.getQueryData(queryKey);
        expect(cacheData).toEqual([
            { id: "1", name: "tool-1" },
            { id: "real-id", name: "tool-new" }
        ]);
        expect(mockOnSuccessCallback).toHaveBeenCalled();
    });

    it("should perform rollback on error", async () => {
        const queryKey = ["tools"];
        const previousData = [{ id: "1", name: "tool-1" }];
        queryClient.setQueryData(queryKey, previousData);

        mockMutationFn.mockRejectedValueOnce(new Error("Network Error"));
        mockUpdateCacheFn.mockImplementation((old: any[] = [], item: any) => [...old, item]);
        mockMapPayloadToOptimistic.mockImplementation((payload, tempId) => ({ id: tempId, ...payload }));

        const { result } = renderHook(
            () =>
                useCrudMutation({
                    ragId: "rag-123",
                    mutationFn: mockMutationFn,
                    queryKey,
                    updateCacheFn: mockUpdateCacheFn,
                    mapPayloadToOptimistic: mockMapPayloadToOptimistic,
                    onErrorCallback: mockOnErrorCallback,
                }),
            { wrapper: createWrapper(queryClient) }
        );

        result.current.mutate({ name: "tool-failed" });

        await waitFor(() => expect(result.current.isError).toBe(true));

        // Verificar que la caché se restauró al estado previo (rollback)
        const cacheData = queryClient.getQueryData(queryKey);
        expect(cacheData).toEqual(previousData);
        expect(mockOnErrorCallback).toHaveBeenCalledWith(expect.any(Error), { name: "tool-failed" });
    });
});
