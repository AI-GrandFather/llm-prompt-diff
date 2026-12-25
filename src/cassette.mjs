/**
 * Deterministic SHA-256 VCR Cassette Record & Replay store for LLM calls.
 * Enables $0 offline CI eval runs with zero network requests.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Deterministic canonical JSON serialization (sorted object keys, undefined omitted).
 */
export function canonicalize(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalize(item)).join(",") + "]";
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
}

/**
 * Compute deterministic SHA-256 hash of an LLM request payload.
 */
export function computeRequestHash({ model, systemPrompt = "", messages = [], tools = [], temperature = 0 } = {}) {
  const payload = {
    model: String(model || ""),
    systemPrompt: String(systemPrompt || ""),
    messages: Array.isArray(messages) ? messages : [],
    tools: Array.isArray(tools) ? tools : [],
    temperature: temperature ?? 0,
  };
  return createHash("sha256").update(canonicalize(payload)).digest("hex");
}

export class CassetteStore {
  constructor(dir) {
    this.dir = dir;
  }

  filePathForHash(hash) {
    return join(this.dir, `${hash.slice(0, 16)}.json`);
  }

  has(request) {
    const hash = computeRequestHash(request);
    return existsSync(this.filePathForHash(hash));
  }

  get(request) {
    const hash = computeRequestHash(request);
    const fp = this.filePathForHash(hash);
    if (!existsSync(fp)) return null;
    const data = JSON.parse(readFileSync(fp, "utf8"));
    if (data.hash && data.hash !== hash) {
      return null;
    }
    return {
      ...data.response,
      hash,
      cassetteFile: fp,
      source: "cassette",
    };
  }

  set(request, response, meta = {}) {
    mkdirSync(this.dir, { recursive: true });
    const hash = computeRequestHash(request);
    const fp = this.filePathForHash(hash);
    const record = {
      version: 1,
      hash,
      caseId: meta.caseId || null,
      recordedAt: meta.recordedAt || new Date().toISOString(),
      request: {
        model: request.model,
        systemPrompt: request.systemPrompt || "",
        messages: request.messages || [],
        tools: request.tools || [],
        temperature: request.temperature ?? 0,
      },
      response: {
        output: response.output ?? "",
        toolCalls: response.toolCalls ?? [],
        usage: response.usage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        latencyMs: response.latencyMs ?? 0,
        rawModel: response.rawModel || request.model,
      },
    };
    writeFileSync(fp, JSON.stringify(record, null, 2) + "\n", "utf8");
    return { hash, filePath: fp };
  }

  list() {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((file) => {
        const fp = join(this.dir, file);
        const data = JSON.parse(readFileSync(fp, "utf8"));
        return { file, path: fp, hash: data.hash, caseId: data.caseId, recordedAt: data.recordedAt };
      });
  }

  prune(activeHashes) {
    const keep = new Set(activeHashes);
    const removed = [];
    for (const item of this.list()) {
      if (!keep.has(item.hash)) {
        unlinkSync(item.path);
        removed.push(item.file);
      }
    }
    return removed;
  }
}
