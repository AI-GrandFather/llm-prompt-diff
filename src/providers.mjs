/**
 * Zero-dependency fetch adapters for OpenAI-compatible, Anthropic Messages,
 * local Ollama ($0), and deterministic Mock/Cassette providers.
 */

import { computeRequestHash } from "./cassette.mjs";
import { estimatePromptTokens, estimateTokens } from "./tokenizer.mjs";

const PROVIDER_DEFAULTS = {
  openai: { baseUrl: "https://api.openai.com/v1", envKey: "OPENAI_API_KEY" },
  xai: { baseUrl: "https://api.x.ai/v1", envKey: "XAI_API_KEY" },
  grok: { baseUrl: "https://api.x.ai/v1", envKey: "XAI_API_KEY" },
  groq: { baseUrl: "https://api.groq.com/openai/v1", envKey: "GROQ_API_KEY" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", envKey: "OPENROUTER_API_KEY" },
  together: { baseUrl: "https://api.together.xyz/v1", envKey: "TOGETHER_API_KEY" },
  anthropic: { baseUrl: "https://api.anthropic.com/v1", envKey: "ANTHROPIC_API_KEY" },
  ollama: { baseUrl: "http://localhost:11434", envKey: null },
  mock: { baseUrl: null, envKey: null },
};

export function inferProvider(model = "", explicitProvider) {
  if (explicitProvider) return explicitProvider.toLowerCase();
  const m = String(model).toLowerCase();
  if (m === "mock" || m.startsWith("mock/")) return "mock";
  if (m.startsWith("claude-")) return "anthropic";
  if (m.startsWith("grok-")) return "xai";
  if (m.startsWith("ollama/") || m.startsWith("ollama:")) return "ollama";
  return "openai";
}

function normalizeToolsForOpenAI(tools = []) {
  return tools.map((t) =>
    t.type === "function"
      ? t
      : {
          type: "function",
          function: {
            name: t.name,
            description: t.description || "",
            parameters: t.parameters || t.input_schema || { type: "object", properties: {} },
          },
        }
  );
}

function normalizeToolsForAnthropic(tools = []) {
  return tools.map((t) => {
    const fn = t.type === "function" && t.function ? t.function : t;
    return {
      name: fn.name,
      description: fn.description || "",
      input_schema: fn.input_schema || fn.parameters || { type: "object", properties: {} },
    };
  });
}

async function callOpenAICompatible(request, providerName) {
  const defaults = PROVIDER_DEFAULTS[providerName] || PROVIDER_DEFAULTS.openai;
  const baseUrl = (request.baseUrl || process.env.LLM_BASE_URL || defaults.baseUrl).replace(/\/+$/, "");
  const apiKey = request.apiKey || (defaults.envKey ? process.env[defaults.envKey] : "") || process.env.OPENAI_API_KEY;

  if (!apiKey && !request.baseUrl) {
    throw new Error(`Missing API key for provider "${providerName}". Set ${defaults.envKey || "OPENAI_API_KEY"}.`);
  }

  const messages = [];
  if (request.systemPrompt) {
    messages.push({ role: "system", content: request.systemPrompt });
  }
  for (const m of request.messages || []) {
    messages.push({ role: m.role, content: m.content });
  }

  const body = {
    model: request.model,
    messages,
    temperature: request.temperature ?? 0,
  };
  if (request.maxTokens) body.max_tokens = request.maxTokens;
  if (request.tools && request.tools.length > 0) {
    body.tools = normalizeToolsForOpenAI(request.tools);
  }

  const started = performance.now();
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const latencyMs = Math.round(performance.now() - started);

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`${providerName} API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  const choice = data.choices?.[0]?.message || {};
  const output = typeof choice.content === "string" ? choice.content : "";
  const toolCalls = (choice.tool_calls || []).map((tc) => {
    let args = {};
    if (typeof tc.function?.arguments === "string") {
      try {
        args = JSON.parse(tc.function.arguments);
      } catch {
        args = { _raw: tc.function.arguments };
      }
    } else if (tc.function?.arguments && typeof tc.function.arguments === "object") {
      args = tc.function.arguments;
    }
    return { id: tc.id, name: tc.function?.name || tc.name, args };
  });

  const inputTokens = data.usage?.prompt_tokens ?? estimatePromptTokens(request);
  const outputTokens = data.usage?.completion_tokens ?? estimateTokens(output);

  return {
    output,
    toolCalls,
    usage: {
      inputTokens,
      outputTokens,
      totalTokens: data.usage?.total_tokens ?? inputTokens + outputTokens,
    },
    latencyMs,
    rawModel: data.model || request.model,
    source: "live",
  };
}

async function callAnthropic(request) {
  const baseUrl = (request.baseUrl || PROVIDER_DEFAULTS.anthropic.baseUrl).replace(/\/+$/, "");
  const apiKey = request.apiKey || process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error('Missing API key for provider "anthropic". Set ANTHROPIC_API_KEY.');
  }

  const body = {
    model: request.model,
    max_tokens: request.maxTokens || 1024,
    temperature: request.temperature ?? 0,
    messages: (request.messages || []).map((m) => ({ role: m.role, content: m.content })),
  };
  if (request.systemPrompt) body.system = request.systemPrompt;
  if (request.tools && request.tools.length > 0) {
    body.tools = normalizeToolsForAnthropic(request.tools);
  }

  const started = performance.now();
  const res = await fetch(`${baseUrl}/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });
  const latencyMs = Math.round(performance.now() - started);

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  const blocks = Array.isArray(data.content) ? data.content : [];
  const output = blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
  const toolCalls = blocks
    .filter((b) => b.type === "tool_use")
    .map((b) => ({ id: b.id, name: b.name, args: b.input || {} }));

  const inputTokens = data.usage?.input_tokens ?? estimatePromptTokens(request);
  const outputTokens = data.usage?.output_tokens ?? estimateTokens(output);

  return {
    output,
    toolCalls,
    usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
    latencyMs,
    rawModel: data.model || request.model,
    source: "live",
  };
}

async function callOllama(request) {
  const baseUrl = (request.baseUrl || process.env.OLLAMA_HOST || PROVIDER_DEFAULTS.ollama.baseUrl).replace(/\/+$/, "");
  const model = String(request.model).replace(/^ollama[/:]/i, "");

  const messages = [];
  if (request.systemPrompt) messages.push({ role: "system", content: request.systemPrompt });
  for (const m of request.messages || []) {
    messages.push({ role: m.role, content: m.content });
  }

  const body = {
    model,
    messages,
    stream: false,
    options: { temperature: request.temperature ?? 0 },
  };
  if (request.tools && request.tools.length > 0) {
    body.tools = normalizeToolsForOpenAI(request.tools);
  }

  const started = performance.now();
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const latencyMs = Math.round(performance.now() - started);

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Ollama API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  const output = data.message?.content || "";
  const toolCalls = (data.message?.tool_calls || []).map((tc, i) => ({
    id: `ollama_tc_${i}`,
    name: tc.function?.name || tc.name,
    args: tc.function?.arguments || {},
  }));

  const inputTokens = data.prompt_eval_count ?? estimatePromptTokens(request);
  const outputTokens = data.eval_count ?? estimateTokens(output);

  return {
    output,
    toolCalls,
    usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
    latencyMs,
    rawModel: data.model || model,
    source: "live",
  };
}

/**
 * Deterministic zero-network local mock provider for demos and CI tests.
 */
export function callMock(request) {
  if (request.mockResponse) {
    const mock = request.mockResponse;
    const output = typeof mock === "string" ? mock : mock.output ?? "";
    const toolCalls = typeof mock === "object" && Array.isArray(mock.toolCalls) ? mock.toolCalls : [];
    const inputTokens = mock.usage?.inputTokens ?? estimatePromptTokens(request);
    const outputTokens = mock.usage?.outputTokens ?? estimateTokens(output + JSON.stringify(toolCalls));
    return {
      output,
      toolCalls,
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      latencyMs: mock.latencyMs ?? 12,
      rawModel: request.model || "mock",
      source: "mock",
    };
  }

  const lastUser = [...(request.messages || [])].reverse().find((m) => m.role === "user");
  const promptText = String(lastUser?.content || "");
  const output = `[mock:${request.model || "mock"}] Received: ${promptText.slice(0, 120)}`;
  const inputTokens = estimatePromptTokens(request);
  const outputTokens = estimateTokens(output);
  return {
    output,
    toolCalls: [],
    usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
    latencyMs: 8,
    rawModel: request.model || "mock",
    source: "mock",
  };
}

export async function callLiveProvider(request) {
  const provider = inferProvider(request.model, request.provider);
  if (provider === "mock") return callMock(request);
  if (provider === "anthropic") return callAnthropic(request);
  if (provider === "ollama") return callOllama(request);
  return callOpenAICompatible(request, provider);
}

/**
 * Execute an LLM request under one of four modes: replay | record | live | mock.
 */
export async function executeRequest({ request, mode = "replay", cassetteStore = null, caseId = "" }) {
  if (mode === "mock") {
    return callMock(request);
  }

  if (mode === "replay") {
    if (!cassetteStore) {
      throw new Error("Replay mode requires a CassetteStore");
    }
    const hit = cassetteStore.get(request);
    if (!hit) {
      const hash = computeRequestHash(request);
      throw new Error(
        `Cassette miss for case "${caseId}" (hash ${hash.slice(0, 16)}). Run with --mode record to capture it, or --mode mock for local testing.`
      );
    }
    return hit;
  }

  if (mode === "record") {
    const response = await callLiveProvider(request);
    if (cassetteStore) {
      cassetteStore.set(request, response, { caseId });
    }
    return response;
  }

  if (mode === "live") {
    return callLiveProvider(request);
  }

  throw new Error(`Unsupported mode "${mode}". Expected replay, record, live, or mock.`);
}
