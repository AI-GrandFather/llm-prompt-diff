/**
 * Eval suite loader and bounded-concurrency runner.
 */

import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { evaluateAll } from "./assertions.mjs";
import { CassetteStore, computeRequestHash } from "./cassette.mjs";
import { executeRequest, inferProvider } from "./providers.mjs";
import { calculateCost, roundUsd } from "./tokenizer.mjs";

export function loadSuite(suitePath) {
  const absPath = resolve(suitePath);
  const suiteDir = dirname(absPath);
  const raw = JSON.parse(readFileSync(absPath, "utf8"));
  return resolveSuiteObject(raw, { suiteDir, suitePath: absPath });
}

export function resolveSuiteObject(raw, { suiteDir = process.cwd(), suitePath = "", readRelativeFile = null } = {}) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.cases)) {
    throw new Error('Invalid eval suite: expected an object with a "cases" array.');
  }

  let systemPrompt = raw.systemPrompt || "";
  if (!systemPrompt && raw.systemPromptFile) {
    if (readRelativeFile) {
      systemPrompt = readRelativeFile(raw.systemPromptFile);
    } else {
      const promptPath = isAbsolute(raw.systemPromptFile)
        ? raw.systemPromptFile
        : resolve(suiteDir, raw.systemPromptFile);
      systemPrompt = readFileSync(promptPath, "utf8");
    }
  }

  const cassettesDir = raw.cassettesDir
    ? isAbsolute(raw.cassettesDir)
      ? raw.cassettesDir
      : resolve(suiteDir, raw.cassettesDir)
    : resolve(suiteDir, ".cassettes");

  return {
    ...raw,
    name: raw.name || "unnamed-suite",
    model: raw.model || "gpt-4.1-mini",
    provider: raw.provider || inferProvider(raw.model || "gpt-4.1-mini"),
    temperature: raw.temperature ?? 0,
    systemPrompt,
    tools: Array.isArray(raw.tools) ? raw.tools : [],
    cassettesDir,
    _suitePath: suitePath,
    _suiteDir: suiteDir,
  };
}

export function normalizeCaseRequest(suite, testCase) {
  const messages = Array.isArray(testCase.messages)
    ? testCase.messages
    : testCase.input !== undefined
      ? [{ role: "user", content: String(testCase.input) }]
      : [];

  return {
    model: testCase.model || suite.model,
    provider: testCase.provider || suite.provider || inferProvider(testCase.model || suite.model),
    systemPrompt: testCase.systemPrompt !== undefined ? testCase.systemPrompt : suite.systemPrompt || "",
    messages,
    tools: testCase.tools !== undefined ? testCase.tools : suite.tools || [],
    temperature: testCase.temperature !== undefined ? testCase.temperature : suite.temperature ?? 0,
    maxTokens: testCase.maxTokens || suite.maxTokens,
    baseUrl: testCase.baseUrl || suite.baseUrl,
    mockResponse: testCase.mockResponse,
  };
}

export async function runSuite(suite, options = {}) {
  const mode = options.mode || "replay";
  const concurrency = Math.max(1, Number(options.concurrency || 4));
  const cassettesDir = options.cassettesDir ? resolve(options.cassettesDir) : suite.cassettesDir;
  const cassetteStore = new CassetteStore(cassettesDir);

  let cases = suite.cases || [];
  if (options.filterTag) {
    cases = cases.filter((c) => Array.isArray(c.tags) && c.tags.includes(options.filterTag));
  }
  if (options.filterId) {
    cases = cases.filter((c) => c.id === options.filterId);
  }

  const results = new Array(cases.length);
  let cursor = 0;

  async function worker() {
    while (cursor < cases.length) {
      const idx = cursor;
      cursor += 1;
      const testCase = cases[idx];
      const request = normalizeCaseRequest(suite, testCase);
      const requestHash = computeRequestHash(request);

      try {
        const response = await executeRequest({
          request,
          mode,
          cassetteStore,
          caseId: testCase.id,
        });

        const usage = response.usage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
        const cost = calculateCost({
          model: request.model,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        });

        const evalRes = evaluateAll(testCase.assertions || [], {
          output: response.output,
          toolCalls: response.toolCalls || [],
          usage,
          latencyMs: response.latencyMs ?? 0,
          costUsd: cost.totalCostUsd,
        });

        results[idx] = {
          id: testCase.id,
          description: testCase.description || "",
          tags: testCase.tags || [],
          model: request.model,
          provider: request.provider,
          requestHash,
          source: response.source,
          passed: evalRes.passed,
          error: null,
          output: response.output,
          toolCalls: response.toolCalls || [],
          usage,
          costUsd: cost.totalCostUsd,
          costPer1kRunsUsd: cost.costPer1kRunsUsd,
          latencyMs: response.latencyMs ?? 0,
          slopScore: evalRes.slopScore,
          slopMatches: evalRes.slopMatches,
          assertions: evalRes.results,
        };
      } catch (err) {
        results[idx] = {
          id: testCase.id,
          description: testCase.description || "",
          tags: testCase.tags || [],
          model: request.model,
          provider: request.provider,
          requestHash,
          source: mode,
          passed: false,
          error: err.message,
          output: "",
          toolCalls: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          costUsd: 0,
          costPer1kRunsUsd: 0,
          latencyMs: 0,
          slopScore: 0,
          slopMatches: [],
          assertions: [
            {
              type: "execution",
              passed: false,
              message: err.message,
            },
          ],
        };
      }
    }
  }

  const workerCount = Math.min(concurrency, Math.max(1, cases.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const failed = total - passed;
  const totalInputTokens = results.reduce((sum, r) => sum + (r.usage?.inputTokens || 0), 0);
  const totalOutputTokens = results.reduce((sum, r) => sum + (r.usage?.outputTokens || 0), 0);
  const totalTokens = totalInputTokens + totalOutputTokens;
  const totalCostUsd = roundUsd(results.reduce((sum, r) => sum + (r.costUsd || 0), 0));
  const costPer1kRunsUsd = roundUsd(totalCostUsd * 1000, 4);
  const avgLatencyMs = total > 0 ? Math.round(results.reduce((sum, r) => sum + (r.latencyMs || 0), 0) / total) : 0;
  const avgSlopScore =
    total > 0 ? Math.round((results.reduce((sum, r) => sum + (r.slopScore || 0), 0) / total) * 10) / 10 : 0;

  return {
    schemaVersion: 1,
    suiteName: suite.name,
    description: suite.description || "",
    model: suite.model,
    provider: suite.provider,
    mode,
    gitRef: options.gitRef || null,
    timestamp: new Date().toISOString(),
    summary: {
      total,
      passed,
      failed,
      passRate: total > 0 ? Math.round((passed / total) * 10000) / 100 : 100,
      totalInputTokens,
      totalOutputTokens,
      totalTokens,
      totalCostUsd,
      costPer1kRunsUsd,
      avgLatencyMs,
      avgSlopScore,
    },
    cases: results,
  };
}
