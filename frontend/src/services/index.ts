/**
 * SOLERTIS — Service layer barrel.
 *
 * Components should import from here:
 *   import { ragService, authService, walletService, contributionService } from "@/services";
 *
 * This keeps the boundary between UI and network explicit. If you swap
 * Supabase for something else later, only the internals of these modules
 * change.
 */

export {
  apiRequest,
  ApiRequestError,
  API_BASE_URL,
  getJwt,
  setJwt,
  syncAuthSession,
  clearAuthSession,
} from "./apiClient";
export { authService } from "./authService";
export { ragService } from "./ragService";
export { contributionService } from "./contributionService";
export type { ContributionInput } from "./contributionService";
export { userService } from "./userService";
