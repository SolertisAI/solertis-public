import type { RetrievedContextItem } from "./api";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  created_at: string;
  retrieved_context?: RetrievedContextItem[];
}

export interface BenchmarkQuestion {
  id: string;
  question: string;
  expected_answer: string;
  user_answer: string;
}
