/**
 * Lightweight zero-dependency BPE-approximation token estimator and
 * multi-provider LLM cost calculator.
 */

/** Date the table below was last checked. Prices change: pass --pricing to override them. */
export const PRICING_UPDATED = "2026-12-26";

/**
 * Standard list price in USD per 1,000,000 tokens (input / output).
 * Excludes caching, batch, regional and long-prompt rates; claude-haiku-5-5 is the rate for
 * prompts up to 100,000 tokens. Sources: provider pricing pages and https://models.dev.
 */
export const MODEL_PRICING = {
  // anthropic
  "claude-fable-5-2": { input: 8, output: 40, provider: "anthropic" },
  "claude-fable-5-1": { input: 10, output: 50, provider: "anthropic" },
  "claude-fable-5": { input: 10, output: 50, provider: "anthropic" },
  "claude-opus-5-6": { input: 4, output: 20, provider: "anthropic" },
  "claude-opus-5-5": { input: 4, output: 20, provider: "anthropic" },
  "claude-opus-5": { input: 5, output: 25, provider: "anthropic" },
  "claude-opus-4-8": { input: 5, output: 25, provider: "anthropic" },
  "claude-opus-4-7": { input: 5, output: 25, provider: "anthropic" },
  "claude-opus-4-6": { input: 5, output: 25, provider: "anthropic" },
  "claude-opus-4-5": { input: 5, output: 25, provider: "anthropic" },
  "claude-sonnet-5-6": { input: 2, output: 10, provider: "anthropic" },
  "claude-sonnet-5-5": { input: 2, output: 10, provider: "anthropic" },
  "claude-sonnet-5": { input: 2, output: 10, provider: "anthropic" },
  "claude-sonnet-4-6": { input: 3, output: 15, provider: "anthropic" },
  "claude-sonnet-4-5": { input: 3, output: 15, provider: "anthropic" },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, provider: "anthropic" },
  "claude-haiku-4-5": { input: 1, output: 5, provider: "anthropic" },
  // openai
  "gpt-6.3-astra": { input: 8, output: 40, provider: "openai" },
  "gpt-6.2-astra": { input: 8, output: 40, provider: "openai" },
  "gpt-6-astra": { input: 10, output: 50, provider: "openai" },
  "gpt-6.2-sol": { input: 2, output: 10, provider: "openai" },
  "gpt-6.1-sol": { input: 2, output: 10, provider: "openai" },
  "gpt-6-sol": { input: 2, output: 10, provider: "openai" },
  "gpt-6.1-terra": { input: 1, output: 5, provider: "openai" },
  "gpt-6-luna": { input: 0.1, output: 0.5, provider: "openai" },
  "gpt-5.6-sol": { input: 5, output: 30, provider: "openai" },
  "gpt-5.6-terra": { input: 2, output: 12, provider: "openai" },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, provider: "openai" },
  "gpt-5.6": { input: 5, output: 30, provider: "openai" },
  "gpt-4.1": { input: 2, output: 8, provider: "openai" },
  "gpt-4.1-mini": { input: 0.4, output: 1.6, provider: "openai" },
  "gpt-4.1-nano": { input: 0.1, output: 0.4, provider: "openai" },
  "o3": { input: 2, output: 8, provider: "openai" },
  "o3-mini": { input: 1.1, output: 4.4, provider: "openai" },
  "o4-mini": { input: 1.1, output: 4.4, provider: "openai" },
  "gpt-4o": { input: 2.5, output: 10, provider: "openai" },
  "gpt-4o-mini": { input: 0.15, output: 0.6, provider: "openai" },
  // google
  "gemini-helium": { input: 1.5, output: 7.5, provider: "google" },
  "gemini-4-neon": { input: 3, output: 15, provider: "google" },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5, provider: "google" },
  "gemini-4-carbon": { input: 4, output: 20, provider: "google" },
  "gemini-4-argon": { input: 4, output: 20, provider: "google" },
  "gemini-3.8-flash": { input: 1.5, output: 7.5, provider: "google" },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, provider: "google" },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5, provider: "google" },
  "gemini-2.5-pro": { input: 1.5, output: 7.5, provider: "google" },
  "gemini-2.5-flash": { input: 0.3, output: 2.5, provider: "google" },
  // xai
  "grok-4.7": { input: 2, output: 6, provider: "xai" },
  "grok-4.6": { input: 2, output: 6, provider: "xai" },
  "grok-4.5": { input: 2, output: 6, provider: "xai" },
  "grok-4.3": { input: 1.25, output: 2.5, provider: "xai" },

  // Local Ollama & Mock ($0)
  "ollama": { input: 0.0, output: 0.0, provider: "ollama" },
  "mock": { input: 0.0, output: 0.0, provider: "mock" },
};

/**
 * Add or replace prices, e.g. { "my-model": { "input": 1, "output": 4 } }.
 */
export function overridePricing(table) {
  for (const [name, price] of Object.entries(table)) {
    if (!Number.isFinite(price?.input) || !Number.isFinite(price?.output)) {
      throw new Error(`Invalid price for "${name}": expected numeric "input" and "output"`);
    }
    MODEL_PRICING[name.toLowerCase()] = { provider: "custom", ...price };
  }
}

const LOCAL_PREFIXES = ["ollama/", "ollama:", "llama", "qwen", "mistral", "phi", "gemma", "deepseek-r1:", "codellama", "mock"];

// Pre-tokenization pattern modeled on cl100k_base / o200k_base boundaries.
const TOKEN_CHUNK_RE =
  /'(?:s|t|re|ve|m|ll|d)| ?[A-Za-z]+| ?[0-9]{1,3}| ?[^\sA-Za-z0-9]+|\r?\n|\s+/gi;

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;
const EMOJI_RE = /\p{Extended_Pictographic}/gu;

/**
 * Estimate token count for a text string using a deterministic BPE approximation.
 * Typical accuracy is within ~5-10% of cl100k_base / o200k_base on English & JSON/code.
 */
export function estimateTokens(text) {
  if (typeof text !== "string" || text.length === 0) return 0;

  let tokens = 0;
  const chunks = text.match(TOKEN_CHUNK_RE);
  if (!chunks) return Math.ceil(text.length / 4);

  for (const chunk of chunks) {
    if (chunk === "\n" || chunk === "\r\n") {
      tokens += 1;
      continue;
    }
    if (/^\s+$/.test(chunk)) {
      tokens += Math.max(1, Math.ceil(chunk.length / 4));
      continue;
    }

    const cjkMatches = chunk.match(CJK_RE);
    const emojiMatches = chunk.match(EMOJI_RE);
    if (cjkMatches || emojiMatches) {
      const cjkCount = cjkMatches ? cjkMatches.length : 0;
      const emojiCount = emojiMatches ? emojiMatches.length : 0;
      const remaining = Math.max(0, chunk.length - cjkCount - emojiCount * 2);
      tokens += Math.ceil(cjkCount * 1.4) + emojiCount * 2 + (remaining > 0 ? Math.ceil(remaining / 3) : 0);
      continue;
    }

    const trimmed = chunk.startsWith(" ") ? chunk.slice(1) : chunk;
    if (/^[0-9]{1,3}$/.test(trimmed)) {
      tokens += 1;
    } else if (/^[A-Za-z]+$/.test(trimmed)) {
      if (trimmed.length <= 7) {
        tokens += 1;
      } else {
        tokens += Math.ceil(trimmed.length / 4.2);
      }
    } else if (/^'(?:s|t|re|ve|m|ll|d)$/i.test(trimmed)) {
      tokens += 1;
    } else {
      // Punctuation / code operators
      tokens += Math.max(1, Math.ceil(trimmed.length / 2.2));
    }
  }

  return tokens;
}

/**
 * Estimate total prompt tokens for systemPrompt + messages + tool schemas.
 */
export function estimatePromptTokens({ systemPrompt = "", messages = [], tools = [] } = {}) {
  let total = 2; // assistant reply priming
  if (systemPrompt) {
    total += 4 + estimateTokens(systemPrompt);
  }
  for (const msg of messages) {
    total += 4; // role/framing overhead
    if (typeof msg.content === "string") {
      total += estimateTokens(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (typeof part === "string") total += estimateTokens(part);
        else if (part && typeof part.text === "string") total += estimateTokens(part.text);
        else total += estimateTokens(JSON.stringify(part));
      }
    }
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      total += estimateTokens(JSON.stringify(msg.toolCalls));
    }
  }
  if (Array.isArray(tools) && tools.length > 0) {
    total += 8 + estimateTokens(JSON.stringify(tools));
  }
  return total;
}

/**
 * Resolve pricing entry for a model name (supports dated suffixes and local prefixes).
 */
export function resolveModelPricing(model = "") {
  const normalized = String(model).trim().toLowerCase();
  if (!normalized) {
    return { model: "unknown", input: 0, output: 0, provider: "unknown", knownModel: false };
  }

  if (MODEL_PRICING[normalized]) {
    return { model: normalized, ...MODEL_PRICING[normalized], knownModel: true };
  }

  for (const prefix of LOCAL_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(prefix)) {
      return { model: normalized, input: 0, output: 0, provider: normalized.startsWith("mock") ? "mock" : "ollama", knownModel: true };
    }
  }

  // Strip provider prefix like "openai/gpt-4o" or "anthropic/claude-sonnet-4-5"
  const bare = normalized.includes("/") ? normalized.split("/").pop() : normalized;
  if (MODEL_PRICING[bare]) {
    return { model: bare, ...MODEL_PRICING[bare], knownModel: true };
  }

  // Longest prefix match for dated snapshots (e.g., claude-sonnet-4-5-20250929, gpt-4o-2024-11-20)
  const keys = Object.keys(MODEL_PRICING).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (bare.startsWith(key + "-") || bare.startsWith(key + ":")) {
      return { model: key, ...MODEL_PRICING[key], knownModel: true };
    }
  }

  return { model: normalized, input: 0, output: 0, provider: "unknown", knownModel: false };
}

/**
 * Calculate USD cost for a single run and projected cost per 1,000 runs.
 */
export function calculateCost({ model, inputTokens = 0, outputTokens = 0 }) {
  const pricing = resolveModelPricing(model);
  const inputCostUsd = (inputTokens / 1_000_000) * pricing.input;
  const outputCostUsd = (outputTokens / 1_000_000) * pricing.output;
  const totalCostUsd = inputCostUsd + outputCostUsd;

  return {
    model: pricing.model,
    provider: pricing.provider,
    knownModel: pricing.knownModel,
    inputRatePer1M: pricing.input,
    outputRatePer1M: pricing.output,
    inputCostUsd: roundUsd(inputCostUsd),
    outputCostUsd: roundUsd(outputCostUsd),
    totalCostUsd: roundUsd(totalCostUsd),
    costPer1kRunsUsd: roundUsd(totalCostUsd * 1000, 4),
  };
}

export function roundUsd(value, decimals = 6) {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function formatUsd(value) {
  if (value === 0) return "$0.00";
  if (Math.abs(value) < 0.0001) return `$${value.toFixed(6)}`;
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(4)}`;
}

export function listModels() {
  return Object.entries(MODEL_PRICING).map(([name, info]) => ({
    name,
    provider: info.provider,
    inputPer1M: info.input,
    outputPer1M: info.output,
  }));
}
