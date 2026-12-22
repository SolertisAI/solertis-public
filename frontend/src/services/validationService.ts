/**
 * SOLERTIS — Frontend Validation Service.
 *
 * Encapsulates all critical business logic validation for the RAG Node
 * creation wizard. Ensures data integrity before sending to the backend.
 */

import type { CreateRagForm } from "@/data/create-rag";
import { getProviderOptions } from "@/data/modelRegistry";

/**
 * Validates the CreateRagForm data model.
 * Returns an array of error messages. If empty, the form is valid.
 *
 * @param form - The form data to validate.
 * @returns An array of string validation errors.
 */
export function validateCreateRagForm(form: CreateRagForm): string[] {
  const errors: string[] = [];

  // 1. Setup
  if (!form.name || !form.name.trim()) {
    errors.push("El nombre del nodo (Nombre) es obligatorio.");
  }
  if (!form.shortDescription || !form.shortDescription.trim()) {
    errors.push("La descripción corta es obligatoria.");
  }
  if (!form.tags || form.tags.length === 0 || form.tags.some(t => !t.trim())) {
    errors.push("Debes asignar al menos un tag válido.");
  }

  // 2. Benchmarks
  if (!form.benchmarks || form.benchmarks.length === 0 || form.benchmarks.every(b => !b.question.trim() || !b.idealAnswer.trim())) {
    errors.push("Debes ingresar al menos un benchmark de prueba con pregunta y respuesta ideal válidas.");
  }

  // 3. Model Architecture
  const isInferenceAgnostic = form.inferenceModel?.provider === "agnostic";
  if (!form.inferenceModel || (!isInferenceAgnostic && (!form.inferenceModel.model || !form.inferenceModel.model.trim()))) {
    errors.push("El modelo de inferencia es obligatorio en la arquitectura.");
  } else if (!isInferenceAgnostic && (!form.inferenceModel.apiKey || !form.inferenceModel.apiKey.trim())) {
    errors.push("La API Key del modelo de inferencia es obligatoria.");
  }

  if (!form.ingestionModel || !form.ingestionModel.model || !form.ingestionModel.model.trim()) {
    errors.push("El modelo de ingestión es obligatorio en la arquitectura.");
  } else if (!form.ingestionModel.apiKey || !form.ingestionModel.apiKey.trim()) {
    errors.push("La API Key del modelo de ingestión es obligatoria.");
  }

  const isEmbeddingEdgeAi =
    form.embeddingModel?.provider === "edge-ai" ||
    form.embeddingModel?.model?.includes("edge-") ||
    form.embeddingModel?.model?.includes("(Local)");

  if (!form.embeddingModel || !form.embeddingModel.model || !form.embeddingModel.model.trim()) {
    errors.push("El modelo de embeddings es obligatorio en la arquitectura.");
  } else if (
    !isEmbeddingEdgeAi &&
    (!form.embeddingModel.apiKey || !form.embeddingModel.apiKey.trim())
  ) {
    errors.push("La API Key del modelo de embeddings es obligatoria.");
  }

  // 3b. Judge Model
  if (!form.judgeModel || !form.judgeModel.provider || !form.judgeModel.modelName || !form.judgeModel.modelName.trim()) {
    errors.push("El modelo juez (RAGAS) es obligatorio. Selecciona un provider y model name.");
  } else {
    const validProviders = getProviderOptions().map(p => p.value);
    if (!validProviders.includes(form.judgeModel.provider)) {
      errors.push(`El provider del modelo juez debe ser uno de: ${validProviders.join(", ")}.`);
    }
    if (!form.judgeModel.apiKey || !form.judgeModel.apiKey.trim()) {
      errors.push("La API Key del modelo juez (RAGAS) es obligatoria.");
    }
  }

  // 4. Rewards Program
  if (form.rewardEnabled) {
    if (!form.ragasMetrics) {
      errors.push("Debe proporcionar la configuración de las métricas RAGAS.");
    } else {
      const { faithfulness, answerRelevance, contextPrecision, contextRecall } = form.ragasMetrics;
      if (!faithfulness && !answerRelevance && !contextPrecision && !contextRecall) {
        errors.push("Debe seleccionar al menos una métrica de RAGAS para el programa de recompensas.");
      }
    }
    if (!form.campaignStartDate) {
      errors.push("La fecha de inicio de la campaña es obligatoria.");
    }
    if (!form.campaignEndDate) {
      errors.push("La fecha de fin de la campaña es obligatoria.");
    }
    if (form.campaignStartDate && form.campaignEndDate && new Date(form.campaignStartDate) >= new Date(form.campaignEndDate)) {
      errors.push("La fecha de fin debe ser posterior a la fecha de inicio.");
    }
    if (form.campaignPrizePool === undefined || form.campaignPrizePool <= 0) {
      errors.push("El pool de recompensas debe ser mayor a 0.");
    }
  }

  // 5. Credentials
  const isManagedCommunityNeo4j =
    form.dbEngine === "Neo4j" && form.storageTier === "render_community";

  if (form.dbEngine === "Pinecone") {
    if (!form.pineconeApiKey || !form.pineconeApiKey.trim()) {
      errors.push("La Pinecone API Key es obligatoria.");
    }
    if (!form.pineconeIndexHost || !form.pineconeIndexHost.trim()) {
      errors.push("El Pinecone Index Host es obligatorio.");
    }
  } else if (!isManagedCommunityNeo4j) {
    if (!form.neo4jUrl || !form.neo4jUrl.trim()) {
      errors.push("La URL de conexión de la base de datos Neo4j es obligatoria.");
    }
    if (!form.neo4jDatabase || !form.neo4jDatabase.trim()) {
      errors.push("El nombre de la base de datos de Neo4j es obligatorio.");
    }
    if (!form.neo4jUser || !form.neo4jUser.trim()) {
      errors.push("El usuario de Neo4j es obligatorio.");
    }
    if (!form.neo4jPassword || !form.neo4jPassword.trim()) {
      errors.push("La contraseña de Neo4j es obligatoria.");
    }
  }

  // 6. Monetization Model
  if (form.pricingModel === "paid") {
    if (typeof form.pricePerCall !== "number" || form.pricePerCall <= 0) {
      errors.push("Para el modelo de monetización de pago, el costo de consumo (Price per query) debe ser mayor a 0.");
    }
  }



  return errors;
}

// ---------------------------------------------------------------------------
// Validaciones para paneles CRUD de la DataCard (COAD / DDD)
// ---------------------------------------------------------------------------

/** Extensiones de archivo permitidas para fuentes de datos estáticas. */
const ALLOWED_SOURCE_EXTENSIONS = [
  ".pdf",
  ".md",
  ".txt",
  ".json",
  ".csv",
  ".tsv",
  ".xml",
  ".yaml",
  ".yml",
  ".xlsx",
  ".zip",
  ".gz",
] as const;

/**
 * Valida el payload de una nueva fuente de datos antes de enviarlo al backend.
 *
 * @param name - Nombre de la fuente (obligatorio).
 * @param url  - Nombre del archivo seleccionado (opcional). Si se provee,
 *               se verifica que su extensión sea una de las permitidas.
 * @returns Mensaje de error si hay un problema, `null` si es válido.
 */
export function validateSourcePayload(
  name: string,
  url?: string
): string | null {
  if (!name.trim()) {
    return "El nombre de la fuente es obligatorio.";
  }

  if (url) {
    const ext = ("." + url.split(".").pop()?.toLowerCase()) as string;
    if (!ALLOWED_SOURCE_EXTENSIONS.includes(ext as typeof ALLOWED_SOURCE_EXTENSIONS[number])) {
      return `Formato de archivo no soportado. Extensiones válidas: ${ALLOWED_SOURCE_EXTENSIONS.join(", ")}`;
    }
  }

  return null;
}

/**
 * Valida el payload de una nueva fuente de datos SQL antes de enviarlo al backend.
 *
 * @param name             - Nombre de la fuente.
 * @param connectionString - Cadena de conexión SQL (obligatoria).
 * @param tablesToIngestRaw - Tablas a ingerir separadas por coma/salto de línea.
 * @param columnMappingRaw - JSON opcional de mapeo de columnas.
 * @returns Objeto con validación, errores, y valores parseados.
 */
export function validateSqlSourcePayload(
  name: string,
  connectionString: string,
  tablesToIngestRaw: string,
  columnMappingRaw?: string
): {
  isValid: boolean;
  errors: string[];
  parsedTables: string[];
  parsedMapping?: any;
} {
  const errors: string[] = [];

  if (!name.trim()) errors.push("El nombre de la fuente es obligatorio.");
  if (!connectionString.trim()) errors.push("El Connection String es obligatorio.");

  const parsedTables = tablesToIngestRaw
    .split(/[\n,]/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (parsedTables.length === 0) {
    errors.push("Debes especificar al menos una tabla para ingerir.");
  }

  let parsedMapping = undefined;
  if (columnMappingRaw && columnMappingRaw.trim()) {
    try {
      parsedMapping = JSON.parse(columnMappingRaw);
    } catch {
      errors.push("El mapeo de columnas debe ser un JSON válido.");
    }
  }

  return { isValid: errors.length === 0, errors, parsedTables, parsedMapping };
}

/**
 * Valida que el archivo seleccionado para una Skill sea Markdown (.md).
 *
 * @param fileName - Nombre del archivo a validar.
 * @returns Mensaje de error si no es `.md`, `null` si es válido.
 */
export function validateSkillFile(fileName: string): string | null {
  if (!fileName.endsWith(".md")) {
    return "Solo se permiten archivos Markdown (.md)";
  }
  return null;
}
