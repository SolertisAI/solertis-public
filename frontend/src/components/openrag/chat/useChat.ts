"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { ragService } from "@/services/ragService";
import { ApiRequestError } from "@/services/apiClient";
import type { RagNetwork } from "@/data/rags";
import type { ChatMessage } from "@/types/rag-node";
import type { ApiChatSession } from "@/types/api";
import { useStarStatus } from "@/hooks/useStarStatus";
import { useGuestGuard } from "@/hooks/useGuestGuard";

const WELCOME_MESSAGE: ChatMessage = {
  id: "welcome-1",
  role: "assistant",
  content: "¡Hola! Soy tu asistente RAG. ¿En qué puedo ayudarte hoy?",
  created_at: new Date().toISOString(),
};

interface UseChatProps {
  node: RagNetwork;
  onStarToggle?: (ragId: string, starred: boolean, newStars: number) => void;
}

function isAgnosticNode(node: RagNetwork): boolean {
  const model = node.inferenceModel?.toLowerCase() ?? "";
  const provider = node.advancedModels?.inferenceModel?.provider?.toLowerCase() ?? "";
  return model === "agnostic" || provider === "agnostic";
}

export function useChat({ node, onStarToggle }: UseChatProps) {
  const { starred, starCount, starLoading, toggleStar } = useStarStatus(node.id, node.stars, onStarToggle);
  const { requireAuth, isGuest } = useGuestGuard();

  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME_MESSAGE]);
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<ApiChatSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const agnostic = isAgnosticNode(node);
  const lsKey = `solertis_consumer_${node.id}`;

  const [consumerProvider, setConsumerProvider] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    try { return JSON.parse(localStorage.getItem(lsKey) || "{}").provider ?? ""; }
    catch { return ""; }
  });

  const [consumerModel, setConsumerModel] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    try { return JSON.parse(localStorage.getItem(lsKey) || "{}").model ?? ""; }
    catch { return ""; }
  });

  const [consumerApiKey, setConsumerApiKey] = useState<string>("");

  // Purgar inmediatamente cualquier apiKey legada almacenada bajo lsKey (D04 Opción A).
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem(lsKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        Object.prototype.hasOwnProperty.call(parsed, "apiKey")
      ) {
        const provider = typeof parsed.provider === "string" ? parsed.provider : "";
        const model = typeof parsed.model === "string" ? parsed.model : "";
        localStorage.setItem(lsKey, JSON.stringify({ provider, model }));
      }
    } catch {}
  }, [lsKey]);

  useEffect(() => {
    // Nunca persistir API Keys del consumidor en localStorage (D04 Opción A).
    if (!agnostic || isGuest) return;
    try {
      localStorage.setItem(lsKey, JSON.stringify({ provider: consumerProvider, model: consumerModel }));
    } catch {}
  }, [agnostic, isGuest, consumerProvider, consumerModel, lsKey]);

  // Limpiar cualquier stream SSE activo al desmontar o cambiar de nodo
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [node.id]);

  const scrollToBottom = useCallback(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, []);

  useEffect(() => { scrollToBottom(); }, [messages, isTyping, scrollToBottom]);

  const cancelStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      setIsTyping(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await ragService.listChatSessions(node.id);
      setSessions(list);
      return list;
    } catch {
      return [];
    } finally {
      setLoadingSessions(false);
    }
  }, [node.id]);

  const selectSession = useCallback(async (targetSessionId: string) => {
    cancelStream();
    try {
      const { messages: history } = await ragService.getChatSessionMessages(node.id, targetSessionId);
      setSessionId(targetSessionId);
      if (history.length > 0) {
        setMessages(
          history.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            created_at: m.created_at,
            ...(Array.isArray(m.retrieved_context) ? { retrieved_context: m.retrieved_context } : {}),
          })),
        );
      } else {
        setMessages([WELCOME_MESSAGE]);
      }
    } catch {
      // keep current messages on load failure
    }
  }, [cancelStream, node.id]);

  const startNewSession = useCallback(() => {
    cancelStream();
    setSessionId(null);
    setMessages([WELCOME_MESSAGE]);
  }, [cancelStream]);

  const handleSend = async () => {
    const trimmed = input.trim();
    if (!trimmed || isTyping) return;
    // Intercepción: el invitado no puede enviar mensajes (abre GuestAuthModal).
    if (!requireAuth("guest.reason.chat")) return;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: trimmed,
      created_at: new Date().toISOString(),
    };
    const botId = `bot-${Date.now() + 1}`;
    const placeholderBotMsg: ChatMessage = {
      id: botId,
      role: "assistant",
      content: "",
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, userMsg, placeholderBotMsg]);
    setInput("");
    setIsTyping(true);

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const chatPayload = agnostic
        ? {
            message: trimmed,
            consumer_model: consumerModel,
            consumer_api_key: consumerApiKey,
            consumer_provider: consumerProvider,
            session_id: sessionId ?? undefined,
            persist_session: true,
          }
        : {
            message: trimmed,
            session_id: sessionId ?? undefined,
            persist_session: true,
          };

      let receivedTokens = false;

      const response = await ragService.chatStream(node.id, chatPayload, {
        signal: controller.signal,
        onToken: (token) => {
          receivedTokens = true;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botId ? { ...m, content: `${m.content}${token}` } : m,
            ),
          );
        },
      });

      if (response.data?.session_id) {
        setSessionId(response.data.session_id);
      }

      const retrievedContext = Array.isArray(response.data?.retrieved_context)
        ? response.data.retrieved_context
        : undefined;

      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== botId) return m;
          const finalContent =
            response.data?.answer ||
            (receivedTokens ? m.content : "Lo siento, ocurrió un error en la comunicación con el RAG.");
          return {
            ...m,
            content: finalContent,
            ...(retrievedContext ? { retrieved_context: retrievedContext } : {}),
          };
        }),
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // Usuario o desmontaje canceló el stream; conservar lo recibido
        return;
      }
      if (err instanceof Error && err.name === "AbortError") {
        return;
      }
      const errCode = (err as { code?: string } | null)?.code;
      const isTruncated = errCode === "STREAM_TRUNCATED";
      const isStreamTimeout =
        errCode === "STREAM_TIMEOUT" ||
        (err instanceof Error && err.name === "TimeoutError");
      const errorText = isTruncated
        ? "La respuesta se interrumpió antes de completarse. Por favor, inténtalo de nuevo."
        : isStreamTimeout
          ? "La conexión con el servicio RAG agotó el tiempo de espera. Por favor, inténtalo de nuevo."
          : err instanceof ApiRequestError && err.statusCode === 402
            ? "Créditos insuficientes para realizar esta consulta. Recarga tu saldo e inténtalo nuevamente."
            : err instanceof ApiRequestError && err.statusCode === 409
              ? "Consulta en curso. Por favor, espera unos segundos e inténtalo de nuevo."
              : "Error al comunicarse con el servicio RAG.";
      setMessages((prev) =>
        prev.map((m) => (m.id === botId ? { ...m, content: errorText } : m)),
      );
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsTyping(false);
      setTimeout(() => textareaRef.current?.focus(), 100);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); }
  };

  return {
    starred, starCount, starLoading, handleToggleStar: toggleStar,
    messages, input, setInput, isTyping, scrollRef, textareaRef,
    handleSend, handleKeyDown, cancelStream,
    sessionId, sessions, loadingSessions, loadSessions, selectSession, startNewSession,
    agnostic, consumerProvider, setConsumerProvider, consumerModel, setConsumerModel,
    consumerApiKey, setConsumerApiKey,
  };
}
