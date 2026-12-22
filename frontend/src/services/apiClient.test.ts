import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
    apiRequest,
    getJwt,
    setJwt,
    syncAuthSession,
    clearAuthSession,
    JWT_STORAGE_KEY,
    ApiRequestError
} from "./apiClient";

describe("apiClient", () => {
    let fetchMock: any;

    beforeEach(() => {
        fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        vi.stubGlobal("localStorage", {
            getItem: vi.fn(),
            setItem: vi.fn(),
            removeItem: vi.fn(),
        });
        setJwt(null);
    });

    afterEach(() => {
        setJwt(null);
        vi.unstubAllGlobals();
    });

    describe("JWT & HttpOnly session helpers (DT10)", () => {
        it("should keep token only in memory and NEVER write solertis.jwt to localStorage", () => {
            setJwt("new-token");
            expect(getJwt()).toBe("new-token");
            expect(localStorage.setItem).not.toHaveBeenCalled();
            expect(localStorage.removeItem).toHaveBeenCalledWith(JWT_STORAGE_KEY);
        });

        it("should clear in-memory token and remove any legacy solertis.jwt key from localStorage", () => {
            setJwt("ephemeral-token");
            setJwt(null);
            expect(getJwt()).toBeNull();
            expect(localStorage.setItem).not.toHaveBeenCalled();
            expect(localStorage.removeItem).toHaveBeenCalledWith(JWT_STORAGE_KEY);
        });

        it("should sync session with POST /auth/session using credentials: include", async () => {
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: { get: () => "application/json" },
                json: async () => ({ ok: true }),
            });

            await syncAuthSession("aal2-token", 3600);

            expect(getJwt()).toBe("aal2-token");
            expect(localStorage.setItem).not.toHaveBeenCalled();
            expect(fetchMock).toHaveBeenCalledWith(
                expect.stringContaining("/auth/session"),
                expect.objectContaining({
                    method: "POST",
                    credentials: "include",
                    body: JSON.stringify({ access_token: "aal2-token", expires_in: 3600 }),
                })
            );
        });

        it("should clear session with DELETE /auth/session using credentials: include", async () => {
            setJwt("active-token");
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: { get: () => "application/json" },
                json: async () => ({ ok: true }),
            });

            await clearAuthSession();

            expect(getJwt()).toBeNull();
            expect(fetchMock).toHaveBeenCalledWith(
                expect.stringContaining("/auth/session"),
                expect.objectContaining({
                    method: "DELETE",
                    credentials: "include",
                })
            );
        });
    });

    describe("apiRequest", () => {
        it("should perform a successful GET request with credentials: include and return parsed JSON", async () => {
            const mockResponseData = { success: true, data: "hello" };
            fetchMock.mockResolvedValue({
                ok: true,
                status: 200,
                headers: {
                    get: (name: string) => name === "content-type" ? "application/json" : null
                },
                json: async () => mockResponseData,
            });

            const result = await apiRequest("/test-endpoint");

            expect(result).toEqual(mockResponseData);
            expect(fetchMock).toHaveBeenCalledWith(
                expect.stringContaining("/test-endpoint"),
                expect.objectContaining({
                    method: "GET",
                    credentials: "include",
                    headers: expect.objectContaining({
                        Accept: "application/json",
                    }),
                })
            );
            const sentHeaders = fetchMock.mock.calls[0][1].headers;
            expect(sentHeaders["X-Active-Role"]).toBeUndefined();
        });

        it("should inject authorization headers when in-memory JWT token is present and never send X-Active-Role", async () => {
            setJwt("user-jwt-token");
            (localStorage.getItem as any).mockImplementation((key: string) => {
                if (key === "solertis.workspace_mode") return "tecnico";
                return null;
            });

            fetchMock.mockResolvedValue({
                ok: true,
                status: 200,
                headers: {
                    get: (name: string) => name === "content-type" ? "application/json" : null
                },
                json: async () => ({ success: true }),
            });

            await apiRequest("/auth-endpoint");

            expect(fetchMock).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({
                    credentials: "include",
                    headers: expect.objectContaining({
                        Authorization: "Bearer user-jwt-token",
                    }),
                })
            );
            const sentHeaders = fetchMock.mock.calls[0][1].headers;
            expect(sentHeaders["X-Active-Role"]).toBeUndefined();
        });

        it("should throw ApiRequestError when response is not ok", async () => {
            const errorObj = {
                message: "Acceso denegado",
                statusCode: 403,
                path: "/restricted",
                timestamp: "2026-07-17T12:00:00Z"
            };

            fetchMock.mockResolvedValue({
                ok: false,
                status: 403,
                headers: {
                    get: (name: string) => name === "content-type" ? "application/json" : null
                },
                json: async () => errorObj,
            });

            await expect(apiRequest("/restricted")).rejects.toThrow(ApiRequestError);
            
            try {
                await apiRequest("/restricted");
            } catch (err: any) {
                expect(err.statusCode).toBe(403);
                expect(err.message).toBe("Acceso denegado");
            }
        });

        it("should throw network ApiRequestError on fetch rejection", async () => {
            fetchMock.mockRejectedValue(new Error("Failed to fetch"));

            await expect(apiRequest("/error-endpoint")).rejects.toThrow();
            
            try {
                await apiRequest("/error-endpoint");
            } catch (err: any) {
                expect(err.message).toBe("Failed to fetch");
            }
        });

        it("should throw ApiRequestError on non-JSON response", async () => {
            fetchMock.mockResolvedValue({
                ok: true,
                status: 200,
                headers: {
                    get: (name: string) => name === "content-type" ? "text/html" : null
                },
            });

            await expect(apiRequest("/html-endpoint")).rejects.toThrow();
        });
    });
});
