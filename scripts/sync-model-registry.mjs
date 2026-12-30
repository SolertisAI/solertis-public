#!/usr/bin/env node
/**
 * Synchronizes public model registry fallback JSON for the frontend from
 * `backend/config/modelRegistry.json` (Single Source of Truth, D22).
 *
 * Strips internal backend-only fields (`envKey`, `internalProvider`, `aliases`,
 * `defaultTemperature`, and any model with `removed: true`) so the frontend
 * imports a clean, Vercel/Turbopack-safe local JSON file:
 *   `frontend/src/data/modelRegistry.fallback.json`
 *
 * Usage:
 *   node scripts/sync-model-registry.mjs --write
 *   node scripts/sync-model-registry.mjs --check
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const SOURCE_PATH = path.join(REPO_ROOT, "backend", "config", "modelRegistry.json");
const TARGET_PATH = path.join(REPO_ROOT, "frontend", "src", "data", "modelRegistry.fallback.json");

const FORBIDDEN_INTERNAL_KEYS = new Set(["envKey", "internalProvider", "aliases", "removed"]);

function buildPublicFallback(rawRegistry) {
  const providers = [];
  const models = {};
  const embeddingModels = {};

  for (const [providerKey, providerCfg] of Object.entries(rawRegistry)) {
    providers.push({
      value: providerKey,
      label: providerCfg.label,
    });

    const chatEntries = [];
    const embeddingEntries = [];

    for (const [modelId, modelCfg] of Object.entries(providerCfg.models || {})) {
      if (modelCfg.removed === true) continue;
      const caps = Array.isArray(modelCfg.capabilities) ? modelCfg.capabilities : [];

      if (caps.includes("chat")) {
        chatEntries.push({
          id: modelId,
          displayName: modelCfg.displayName,
          capabilities: caps,
          deprecated: Boolean(modelCfg.deprecated),
        });
      }

      if (caps.includes("embedding")) {
        const entry = {
          id: modelId,
          displayName: modelCfg.displayName,
          capabilities: caps,
          deprecated: Boolean(modelCfg.deprecated),
        };
        if (modelCfg.defaultDimensions !== undefined && modelCfg.defaultDimensions !== null) {
          entry.dimensions = modelCfg.defaultDimensions;
        }
        embeddingEntries.push(entry);
      }
    }

    models[providerKey] = chatEntries;
    if (embeddingEntries.length > 0) {
      embeddingModels[providerKey] = embeddingEntries;
    }
  }

  return {
    providers,
    models,
    embeddingModels,
  };
}

function findInternalLeaks(value, currentPath = "$") {
  const leaks = [];
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      leaks.push(...findInternalLeaks(item, `${currentPath}[${idx}]`));
    });
    return leaks;
  }
  if (value && typeof value === "object") {
    for (const [key, val] of Object.entries(value)) {
      if (FORBIDDEN_INTERNAL_KEYS.has(key)) {
        leaks.push(`${currentPath}.${key}`);
      }
      leaks.push(...findInternalLeaks(val, `${currentPath}.${key}`));
    }
  }
  return leaks;
}

const args = new Set(process.argv.slice(2));
const modeWrite = args.has("--write");
const modeCheck = args.has("--check") || !modeWrite;

if (modeWrite && args.has("--check")) {
  console.error("ERROR: Use either --write or --check, not both.");
  process.exit(1);
}

const rawRegistry = JSON.parse(fs.readFileSync(SOURCE_PATH, "utf8"));
const publicFallback = buildPublicFallback(rawRegistry);
const leaks = findInternalLeaks(publicFallback);

if (leaks.length > 0) {
  console.error(`ERROR: Internal fields leaked into generated fallback: ${leaks.join(", ")}`);
  process.exit(1);
}

const serialized = `${JSON.stringify(publicFallback, null, 2)}\n`;

if (modeWrite) {
  fs.mkdirSync(path.dirname(TARGET_PATH), { recursive: true });
  fs.writeFileSync(TARGET_PATH, serialized, "utf8");
  console.log(`MODEL_REGISTRY_SYNC=WRITTEN (${path.relative(REPO_ROOT, TARGET_PATH)})`);
  process.exit(0);
}

if (modeCheck) {
  if (!fs.existsSync(TARGET_PATH)) {
    console.error(`MODEL_REGISTRY_SYNC=FAILED (missing ${path.relative(REPO_ROOT, TARGET_PATH)})`);
    process.exit(1);
  }
  const actual = fs.readFileSync(TARGET_PATH, "utf8");
  let parsedActual;
  try {
    parsedActual = JSON.parse(actual);
  } catch (err) {
    console.error(`MODEL_REGISTRY_SYNC=FAILED (invalid JSON: ${err.message})`);
    process.exit(1);
  }
  const actualLeaks = findInternalLeaks(parsedActual);
  if (actualLeaks.length > 0) {
    console.error(`MODEL_REGISTRY_SYNC=FAILED (internal fields found: ${actualLeaks.join(", ")})`);
    process.exit(1);
  }
  if (actual !== serialized) {
    console.error(
      `MODEL_REGISTRY_SYNC=FAILED (${path.relative(REPO_ROOT, TARGET_PATH)} is out of sync with ${path.relative(REPO_ROOT, SOURCE_PATH)}). Run: node scripts/sync-model-registry.mjs --write`
    );
    process.exit(1);
  }
  console.log("MODEL_REGISTRY_SYNC=OK");
}
