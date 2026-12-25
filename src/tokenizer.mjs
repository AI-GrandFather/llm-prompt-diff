/**
 * Lightweight zero-dependency BPE-approximation token estimator and
 * multi-provider LLM cost calculator.
 */

/**
 * Pricing in USD per 1,000,000 tokens (input / output).
 * Local Ollama and mock models are $0.
 */
export const MODEL_PRICING = Object.freeze({
  // Anthropic
  "claude-opus-4-5": { input: 15.0, output: 75.0, provider: "anthropic" },
  "claude-sonnet-4-5": { input: 3.0, output: 15.0, provider: "anthropic" },
  "claude-haiku-4-5": { input: 0.8, output: 4.0, provider: "anthropic" },
  "claude-3-7-sonnet": { input: 3.0, output: 15.0, provider: "anthropic" },
  "claude-3-5-sonnet": { input: 3.0, output: 15.0, provider: "anthropic" },
  "claude-3-5-haiku": { input: 0.8, output: 4.0, provider: "anthropic" },

  // OpenAI
  "gpt-4.1": { input: 2.0, output: 8.0, provider: "openai" },
  "gpt-4.1-mini": { input: 0.4, output: 1.6, provider: "openai" },
  "gpt-4.1-nano": { input: 0.1, output: 0.4, provider: "openai" },
  "gpt-4o": { input: 2.5, output: 10.0, provider: "openai" },
  "gpt-4o-mini": { input: 0.15, output: 0.6, provider: "openai" },
  "o3": { input: 2.0, output: 8.0, provider: "openai" },
  "o3-mini": { input: 1.1, output: 4.4, provider: "openai" },
  "o4-mini": { input: 1.1, output: 4.4, provider: "openai" },

  // Google Gemini
  "gemini-2.5-pro": { input: 1.25, output: 10.0, provider: "google" },
  "gemini-2.5-flash": { input: 0.15, output: 0.6, provider: "google" },
  "gemini-2.0-flash": { input: 0.1, output: 0.4, provider: "google" },

  // xAI Grok
  "grok-3": { input: 3.0, output: 15.0, provider: "xai" },
  "grok-3-mini": { input: 0.3, output: 0.5, provider: "xai" },
  "grok-2": { input: 2.0, output: 10.0, provider: "xai" },

  // Local Ollama & Mock ($0)
  "ollama": { input: 0.0, output: 0.0, provider: "ollama" },
  "mock": { input: 0.0, output: 0.0, provider: "mock" },
});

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
