/**
 * SOLERTIS — Create RAG form data model.
 *
 * Designed to map 1:1 to a future backend `RagConfig` + `RagNode` resource
 * (see backend/models/RagConfig.js and RagNode.js in brain.cortex).
 *
 * Excluded from the original prototype (per user request):
 *   - Constructor VOI (step 2)
 *   - Aprendizaje Continuo (step 7)
 *   - Sincronización de Aportes (step 9)
 *   - Modelo Juez in Arquitectura de Modelos (step 6)
 *   - "Token de GitHub" removed from Credenciales
 */

import type { RagCategory } from "./rags";

export interface ToolEntry {
  id: string;
  name: string;
  mcpUrl: string;
  headers?: string;
  description: string;
}

export interface StaticSourceEntry {
  id: string;
  fileName: string;
  sourceId: string;
  name: string;
  description: string;
  concepts: string;
  content?: string;
}

export interface SqlSourceEntry {
  id: string;
  name: string;
  description: string;
  concepts: string;
  host: string;
  port: string;
  database: string;
  username: string;
  password: string;
  dbType: string;
  tablesToIngest: string;
  columnMapping: string;
}


export interface BenchmarkEntry {
  id: string;
  question: string;
  idealAnswer: string;
}

export interface ModelConfig {
  provider: string;
  model: string;
  temperature: number;
  apiKey: string;
  dimensions?: number;
}

export interface EvaluationModelEntry {
  id: string;
  provider: "deepseek" | "chatgpt" | "claude" | "gemini" | "";
  modelName: string;
  apiKey: string;
}

export interface RagasMetrics {
  faithfulness: boolean;
  answerRelevance: boolean;
  contextPrecision: boolean;
  contextRecall: boolean;
}

export type PricingModel = "free" | "paid";

export type RepoVisibility = "public" | "private";

export type License =
  | "MIT"
  | "Apache-2.0"
  | "GPL-3.0"
  | "Proprietary";

export interface CreateRagForm {
  // Parent RAG if it's a fork
  parentRagId?: string | null;

  // Step 1: Setup
  name: string;
  shortDescription: string;
  structuredDescription: {
    generalDescription: string;
    specializationAreas: string[];
    recommendedUses: string[];
    limitations: string[];
    otherDetails: string;
  };
  tags: string[];

  // Step 2: Tools
  tools: ToolEntry[];
  communityMcpIds?: string[];

  // Step 3: Data sources
  staticSources: StaticSourceEntry[];
  sqlSources: SqlSourceEntry[];

  // Step 5: Benchmarks
  benchmarks: BenchmarkEntry[];

  // Step 6: Eval (Contributor Questions)
  contributorQuestions: { id: string; text: string; placeholder: string }[];

  // Evaluation models (configured in BenchmarkStep)
  evaluationModels: EvaluationModelEntry[];

  // Step 7: Models
  inferenceModel: ModelConfig;
  ingestionModel: ModelConfig;
  embeddingModel: ModelConfig;
  judgeModel: EvaluationModelEntry;
  topK: number;

  // Step 8: Rewards
  rewardEnabled: boolean;
  ragasMetrics: RagasMetrics;
  campaignStartDate: string;
  campaignEndDate: string;
  campaignPrizePool: number;

  // Step 9: Credentials & Multi-Tenant Storage Tier
  dbEngine: "Neo4j" | "Pinecone";
  storageTier?: "byodb" | "render_community";
  curationMode?: "standard" | "smart_massive";
  neo4jUrl: string;
  neo4jDatabase: string;
  neo4jUser: string;
  neo4jPassword: string;
  pineconeApiKey: string;
  pineconeIndexHost: string;

  // Step 10: Pricing
  pricingModel: PricingModel;
  pricePerCall: number;

  // Step 11: Repository
  license: License;
  visibility: RepoVisibility;

  // Cypher Retrieval
  cypherRetrievalEnabled: boolean;
  cypherInstructions: string;

  // Category
  category: RagCategory;

  // Community Benchmarks (pending import post-creation)
  pendingCommunityBenchmarks: string[];

  // Step 3 (Inserted): Skills
  skills: {
    id: string;
    name: string;
    description: string;
    content: string; // .md content
  }[];
}

export const DEFAULT_FORM: CreateRagForm = {
  parentRagId: null,
  name: "",
  shortDescription: "",
  structuredDescription: {
    generalDescription: "",
    specializationAreas: [""],
    recommendedUses: [""],
    limitations: [
      "La ventana de contexto está fijada en 128k tokens; envíos superiores causarán truncamiento automático.",
      "El corpus indexado puede tener lag de 2h; consultas sobre eventos muy recientes dependen del razonamiento zero-shot del modelo base.",
      "El entorno de inferencia restringe la ejecución de código dinámico a librerías pre-aprobadas."
    ],
    otherDetails: ""
  },
  tags: [],

  tools: [{ id: "tool-1", name: "", mcpUrl: "", headers: "", description: "" }],
  communityMcpIds: [],

  staticSources: [],
  sqlSources: [],

  benchmarks: [{ id: "bench-1", question: "", idealAnswer: "" }],
  contributorQuestions: [
    { id: "q-1", text: "¿Consideras que la respuesta del modelo es precisa y cubre todos los puntos?", placeholder: "Evalúa la respuesta aquí..." }
  ],
  evaluationModels: [
    {
      id: "evm-default",
      provider: "deepseek",
      modelName: "deepseek-chat",
      apiKey: "",
    }
  ],

  inferenceModel: { provider: "agnostic", model: "Agnostic", temperature: 0.3, apiKey: "" },
  ingestionModel: { provider: "deepseek", model: "deepseek-chat", temperature: 0.0, apiKey: "" },
  embeddingModel: {
    provider: "gemini",
    model: "gemini-embedding-001",
    temperature: 0.0,
    apiKey: "",
    dimensions: 768,
  },
  judgeModel: { id: "", provider: "deepseek", modelName: "deepseek-chat", apiKey: "" },
  topK: 3,

  rewardEnabled: true,
  ragasMetrics: {
    faithfulness: true,
    answerRelevance: true,
    contextPrecision: true,
    contextRecall: true,
  },
  campaignStartDate: "",
  campaignEndDate: "",
  campaignPrizePool: 0,

  dbEngine: "Neo4j",
  storageTier: "byodb",
  curationMode: "standard",
  neo4jUrl: "",
  neo4jDatabase: "neo4j",
  neo4jUser: "neo4j",
  neo4jPassword: "",
  pineconeApiKey: "",
  pineconeIndexHost: "",

  pricingModel: "free",
  pricePerCall: 0,

  license: "MIT",
  visibility: "public",
  cypherRetrievalEnabled: false,
  cypherInstructions: "",
  category: "general",
  pendingCommunityBenchmarks: [],
  
  skills: [],
};



export const LICENSE_OPTIONS: { value: License; label: string }[] = [
  { value: "MIT", label: "MIT License" },
  { value: "Apache-2.0", label: "Apache License 2.0" },
  { value: "GPL-3.0", label: "GNU GPLv3" },
  { value: "Proprietary", label: "Propietaria (Sin Licencia Libre)" },
];

// Provider/model lists — legacy hardcoded values para componentes no migrados.
// NUEVOS COMPONENTES: importar funciones de @/data/modelRegistry.
export const PROVIDER_OPTIONS: { value: string; label: string }[] = [
  { value: "deepseek", label: "DeepSeek" },
  { value: "chatgpt", label: "ChatGPT" },
  { value: "claude", label: "Claude" },
  { value: "gemini", label: "Gemini" },
];

export const PROVIDER_MODELS: Record<string, string[]> = {
  deepseek: ["deepseek-chat", "deepseek-reasoner"],
  chatgpt: ["gpt-4o", "gpt-4o-mini", "gpt-3.5-turbo"],
  claude: ["claude-3-5-sonnet-20241022", "claude-3-opus", "claude-3-haiku"],
  gemini: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
};

export const EMBEDDING_MODELS: Record<string, string[]> = {
  chatgpt: ["text-embedding-3-large", "text-embedding-3-small"],
  gemini: ["gemini-embedding-001", "text-embedding-004"],
};

export const EMBEDDING_PROVIDERS = PROVIDER_OPTIONS.filter(p => EMBEDDING_MODELS[p.value]?.length > 0);

/**
 * Wizard step definitions. Ordered as the user will see them.
 * The original prototype had 12 steps; we skip 3 of them (VOI, Learning, Sync)
 * and remove the Judge model from step 6.
 */
export interface WizardStep {
  id: number;
  key: string;
  label: string;
  shortLabel: string;
  icon: string;
  title: string;
  subtitle: string;
}

export const WIZARD_STEPS: WizardStep[] = [
  {
    id: 1,
    key: "setup",
    label: "01. Setup",
    shortLabel: "Setup",
    icon: "terminal-square",
    title: "Nuevo RAG",
    subtitle:
      ">> Inicializando clúster vectorial. Defina los parámetros base del nodo.",
  },
  {
    id: 2,
    key: "tools",
    label: "02. Tools",
    shortLabel: "Tools",
    icon: "wrench",
    title: "Herramientas (Tools)",
    subtitle:
      ">> Sube scripts, APIs o funciones ejecutables para dotar al agente de capacidades de acción.",
  },
  {
    id: 3,
    key: "skills",
    label: "03. Skills",
    shortLabel: "Skills",
    icon: "file-text",
    title: "Habilidades (Skills)",
    subtitle:
      ">> Carga archivos markdown (.md) que describan habilidades de agentes inteligentes para este nodo.",
  },
  {
    id: 4,
    key: "data",
    label: "04. Data",
    shortLabel: "Data",
    icon: "database",
    title: "Fuentes de Datos",
    subtitle:
      ">> Ingesta de conocimiento. Configura documentos estáticos para el nodo.",
  },
  {
    id: 5,
    key: "benchmarks",
    label: "05. Benchmarks",
    shortLabel: "Bench",
    icon: "target",
    title: "Benchmarks",
    subtitle: ">> Defina los casos de prueba y los modelos que evaluarán este RAG.",
  },
  {
    id: 6,
    key: "eval",
    label: "06. Eval",
    shortLabel: "Eval",
    icon: "users",
    title: "Evaluación Colaborativa",
    subtitle: ">> Configure las preguntas de contribuidores para RLHF.",
  },
  {
    id: 7,
    key: "models",
    label: "07. Models",
    shortLabel: "Models",
    icon: "cpu",
    title: "Arquitectura de Modelos",
    subtitle:
      ">> Asigne y configure los motores de IA para cada proceso del clúster.",
  },
  {
    id: 8,
    key: "reward",
    label: "08. Reward",
    shortLabel: "Reward",
    icon: "award",
    title: "Programa de Recompensas (RAGAS)",
    subtitle: ">> Configura el protocolo determinístico de evaluación de Semantic Lift.",
  },
  {
    id: 9,
    key: "creds",
    label: "09. Creds",
    shortLabel: "Creds",
    icon: "key",
    title: "Credenciales",
    subtitle: ">> Configure el acceso a la base de datos vectorial (Neo4j o Pinecone).",
  },
  {
    id: 10,
    key: "price",
    label: "10. Price",
    shortLabel: "Price",
    icon: "badge-dollar-sign",
    title: "Modelo de Monetización",
    subtitle:
      ">> Define el costo de consumo para usuarios finales o permite el acceso de forma gratuita.",
  },
  {
    id: 11,
    key: "deploy",
    label: "11. Licencia",
    shortLabel: "Licencia",
    icon: "file-text",
    title: "Licencia del Nodo RAG",
    subtitle: ">> Seleccione la licencia del nodo RAG y complete el despliegue.",
  },
];

/** Generates a unique id for dynamic list items. */
export function genId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}
