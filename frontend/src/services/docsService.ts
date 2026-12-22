import { apiRequest } from "./apiClient";

export interface DocsFeedbackStats {
  total: number;
  positive: number;
  negative: number;
}

export interface DocsFeedbackResult {
  submitted: boolean;
  stats: DocsFeedbackStats;
}

export async function submitDocsFeedback(
  pagePath: string,
  rating: boolean
): Promise<DocsFeedbackResult> {
  const res = await apiRequest<{ message: string; data: DocsFeedbackResult }>(
    "/docs/feedback",
    {
      method: "POST",
      body: { pagePath, rating },
    }
  );
  return res.data;
}
