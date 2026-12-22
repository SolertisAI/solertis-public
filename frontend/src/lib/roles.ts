import type { WorkspaceMode } from "@/data/rags";

export function mapRawRole(raw: string): WorkspaceMode {
  if (raw === "developer" || raw === "tecnico") return "tecnico";
  if (raw === "provider" || raw === "contribuidor" || raw === "evaluator" || raw === "evaluador")
    return "contribuidor";
  return "consumidor";
}
