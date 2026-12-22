"use strict";

/**
 * Shared utilities for Jupyter Notebook detection and metadata extraction.
 * Avoids duplicating JSON.parse + nbformat logic across controllers.
 */

const NBFORMAT_KEY = "nbformat";

/**
 * Check whether a raw content string is a Jupyter Notebook
 * (valid JSON with a top-level `nbformat` field).
 *
 * @param {string|null|undefined} content
 * @returns {boolean}
 */
function isNotebook(content) {
  if (typeof content !== "string") return false;
  try {
    const parsed = JSON.parse(content);
    return !!(parsed && parsed[NBFORMAT_KEY]);
  } catch {
    return false;
  }
}

/**
 * Parse a notebook JSON string and return structured metadata.
 * Returns defaults (no throw) if the content is invalid.
 *
 * @param {string} content
 * @returns {{ kernelName: string, cellCount: number, lastRunAt: string|null }}
 */
function extractNotebookMeta(content) {
  let kernelName = "python3";
  let cellCount = 0;
  let lastRunAt = null;

  try {
    const parsed = JSON.parse(content);
    kernelName =
      parsed?.metadata?.kernelspec?.name ||
      parsed?.metadata?.kernel_info?.name ||
      "python3";
    cellCount = parsed?.cells?.length || 0;
    lastRunAt = parsed?.metadata?.["last_modified"] || null;
  } catch {
    // use defaults
  }

  return { kernelName, cellCount, lastRunAt };
}

module.exports = { isNotebook, extractNotebookMeta };
