"use client";
import { useLanguage } from "@/context/LanguageContext";
import { Wrench } from "lucide-react";
import { genId, type ToolEntry } from "@/data/create-rag";
import { useCreateRag } from "@/context/CreateRagContext";
import {
  StepHeader,
  StepFooter,
  InputGroup,
  MiniLabel,
  TrashButton,
  AddButton,
  CyberInput,
} from "./FormPrimitives";

export function ToolsStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();

  function addTool() {
    setForm((f) => ({
      ...f,
      tools: [
        ...f.tools,
        { id: genId("tool"), name: "", mcpUrl: "", headers: "", description: "" },
      ],
    }));
  }

  function removeTool(id: string) {
    setForm((f) => ({
      ...f,
      tools: f.tools.length > 1 ? f.tools.filter((t) => t.id !== id) : f.tools,
    }));
  }

  function updateTool(id: string, patch: Partial<ToolEntry>) {
    setForm((f) => ({
      ...f,
      tools: f.tools.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  }

  return (
    <>
      <StepHeader
        icon={Wrench}
        title={t("create.tools.title")}
        subtitle={t("create.tools.subtitle")}
      />

      {/* Sección 2: Servidores MCP Locales / Personalizados */}
      <div className="mb-4">
        <MiniLabel>{t("create.tools.localLabel")}</MiniLabel>
      </div>

      <div className="flex flex-col gap-6">
        {form.tools.map((tool, idx) => (
          <div
            key={tool.id}
            className="relative rounded-sm border border-white/10 bg-black/40 p-6 transition-all focus-within:border-[var(--accent-cyan)]"
          >
            <TrashButton onClick={() => removeTool(tool.id)} />

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <InputGroup className="p-3">
                <MiniLabel>{t("create.tools.toolName")}</MiniLabel>
                <CyberInput
                  value={tool.name}
                  onChange={(v) => updateTool(tool.id, { name: v })}
                  placeholder="Ej: Buscador_Web"
                  mono
                  className="text-xs"
                />
              </InputGroup>
              <InputGroup className="p-3">
                <MiniLabel>{t("create.tools.toolUrl")}</MiniLabel>
                <CyberInput
                  value={tool.mcpUrl}
                  onChange={(v) => updateTool(tool.id, { mcpUrl: v })}
                  placeholder="http://localhost:5001/sse"
                  mono
                  className="text-xs"
                />
              </InputGroup>
              <InputGroup className="p-3">
                <MiniLabel>{t("create.tools.toolHeaders")}</MiniLabel>
                <CyberInput
                  value={tool.headers || ""}
                  onChange={(v) => updateTool(tool.id, { headers: v })}
                  placeholder='Ej: {"Authorization": "Bearer ..."} o token_api'
                  mono
                  className="text-xs"
                />
              </InputGroup>
              <InputGroup className="p-3">
                <MiniLabel>{t("create.tools.toolDesc")}</MiniLabel>
                <CyberInput
                  value={tool.description}
                  onChange={(v) => updateTool(tool.id, { description: v })}
                  placeholder="Describe qué herramientas y funciones provee..."
                  className="text-xs"
                />
              </InputGroup>
            </div>
          </div>
        ))}
      </div>

      <AddButton onClick={addTool} label={t("create.tools.addTool")} />

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}
