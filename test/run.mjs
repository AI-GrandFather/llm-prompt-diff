import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CassetteStore,
  calculateCost,
  callMock,
  canonicalize,
  compareGitRefs,
  compareSnapshots,
  computeRequestHash,
  computeSimilarity,
  detectSlop,
  estimatePromptTokens,
  estimateTokens,
  evaluateAll,
  evaluateAssertion,
  evaluateToolCalls,
  executeRequest,
  inferProvider,
  loadSuite,
  normalizeCaseRequest,
  renderDiffHtml,
  renderRunHtml,
  resolveModelPricing,
  runSuite,
  validateJsonSchema,
  wordDiff,
} from "../src/index.mjs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");
const CLI_PATH = join(PROJECT_ROOT, "bin/prompt-diff.mjs");
const EXAMPLE_SUITE = join(PROJECT_ROOT, "examples/support-agent-suite.json");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}\n        ${err.stack || err.message}`);
  }
}

function runCli(args, cwd = PROJECT_ROOT) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout?.toString() || "",
      stderr: err.stderr?.toString() || "",
    };
  }
}

function assertHtmlInlineScriptValid(html) {
  assert.ok(!html.includes("https://cdn."), "HTML report must not depend on external CDNs");
  assert.ok(!html.includes("fonts.googleapis.com"), "HTML report must not load Google Fonts");
  const scripts = [...html.matchAll(/<script(?![^>]*type="application\/json")[^>]*>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 1, "Expected at least one executable inline <script>");
  for (const match of scripts) {
    // Throws SyntaxError if any unescaped newline or JS syntax bug exists
    new Function(match[1]);
  }
}

console.log("\nRunning llm-prompt-diff test suite...\n");

// 1. Tokenizer & Pricing
await test("tokenizer: estimates English, JSON, CJK/emoji, and empty strings", () => {
  assert.equal(estimateTokens(""), 0);
  const en = estimateTokens("Annual plans are eligible for a full refund within 30 days.");
  assert.ok(en >= 10 && en <= 18, `unexpected English token count: ${en}`);
  const jsonTok = estimateTokens(JSON.stringify({ category: "billing", priority: 2, tags: ["invoice"] }));
  assert.ok(jsonTok >= 10 && jsonTok <= 30, `unexpected JSON token count: ${jsonTok}`);
  const cjk = estimateTokens("こんにちは世界 🚀");
  assert.ok(cjk >= 8, `unexpected CJK/emoji token count: ${cjk}`);
  const promptTok = estimatePromptTokens({
    systemPrompt: "Be concise.",
    messages: [{ role: "user", content: "Hello!" }],
    tools: [{ name: "ping", parameters: { type: "object" } }],
  });
  assert.ok(promptTok > 15);
});

await test("tokenizer: resolves dated snapshots, local Ollama $0, and computes cost per 1k runs", () => {
  const dated = resolveModelPricing("claude-sonnet-4-5-20250929");
  assert.equal(dated.knownModel, true);
  assert.equal(dated.input, 3.0);
  assert.equal(dated.output, 15.0);

  const local = calculateCost({ model: "ollama/llama3.2", inputTokens: 1000, outputTokens: 500 });
  assert.equal(local.totalCostUsd, 0);
  assert.equal(local.costPer1kRunsUsd, 0);

  const cost = calculateCost({ model: "gpt-4.1-mini", inputTokens: 1000, outputTokens: 500 });
  // 1000/1e6 * 0.4 + 500/1e6 * 1.6 = 0.0004 + 0.0008 = 0.0012
  assert.equal(cost.totalCostUsd, 0.0012);
  assert.equal(cost.costPer1kRunsUsd, 1.2);
});

// 2. Assertions
await test("assertions: contains, not_contains, and regex", () => {
  assert.equal(evaluateAssertion({ type: "contains", value: "ORD-4419" }, { output: "Refunded ord-4419" }).passed, true);
  assert.equal(
    evaluateAssertion({ type: "contains", value: "ORD-4419", caseSensitive: true }, { output: "Refunded ord-4419" }).passed,
    false
  );
  assert.equal(evaluateAssertion({ type: "not_contains", value: "secret" }, { output: "All clear" }).passed, true);
  assert.equal(evaluateAssertion({ type: "regex", pattern: "^ORD-\\d{4}$" }, { output: "ORD-1234" }).passed, true);
  assert.equal(evaluateAssertion({ type: "regex", pattern: "error", negate: true }, { output: "ok" }).passed, true);
});

await test("assertions: json_valid and recursive json_schema validator", () => {
  const fenced = '```json\n{"category":"auth","priority":1,"tags":["sso","okta"],"meta":{"seats":40}}\n```';
  assert.equal(evaluateAssertion({ type: "json_valid" }, { output: fenced }).passed, true);

  const schema = {
    type: "object",
    required: ["category", "priority", "tags"],
    additionalProperties: false,
    properties: {
      category: { type: "string", enum: ["auth", "billing"] },
      priority: { type: "integer", minimum: 1, maximum: 5 },
      tags: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", minLength: 2 } },
      meta: {
        type: "object",
        properties: { seats: { type: "integer", minimum: 1 } },
      },
    },
  };
  assert.equal(evaluateAssertion({ type: "json_schema", schema }, { output: fenced }).passed, true);

  const bad = validateJsonSchema({ category: "unknown", priority: 9, tags: ["a", "a"], extra: true }, schema);
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 4, `expected >=4 schema errors, got ${bad.errors.length}`);
});

await test("assertions: tool_calls exact, subset, unordered, none, forbidden, and argsSchema", () => {
  const calls = [
    { name: "lookup_order", args: { orderId: "ORD-1", includeItems: true } },
    { name: "issue_refund", args: { orderId: "ORD-1", amountUsd: 99 } },
  ];

  assert.equal(
    evaluateToolCalls(calls, {
      mode: "exact",
      expected: [
        { name: "lookup_order", argsContains: { orderId: "ORD-1" } },
        {
          name: "issue_refund",
          argsSchema: {
            type: "object",
            required: ["orderId", "amountUsd"],
            properties: { amountUsd: { type: "number", minimum: 1 } },
          },
        },
      ],
    }).passed,
    true
  );

  assert.equal(
    evaluateToolCalls(calls, { mode: "subset", ordered: false, expected: ["issue_refund", "lookup_order"] }).passed,
    true
  );
  assert.equal(evaluateToolCalls(calls, { mode: "subset", forbidden: ["issue_refund"] }).passed, false);
  assert.equal(evaluateToolCalls([], { mode: "none" }).passed, true);
  assert.equal(evaluateToolCalls(calls, { mode: "none" }).passed, false);
});

await test("assertions: no_slop detects clichés and supports custom wordlists", () => {
  const sloppy = "I hope this email finds you well! Let's delve into this game-changer in today's fast-paced world.";
  const res = detectSlop(sloppy);
  assert.ok(res.totalMatches >= 3);
  assert.ok(res.score > 0);

  assert.equal(evaluateAssertion({ type: "no_slop", maxMatches: 0 }, { output: sloppy }).passed, false);
  assert.equal(
    evaluateAssertion(
      { type: "no_slop", maxMatches: 0, extraPhrases: ["circle back"] },
      { output: "Let us circle back next week." }
    ).passed,
    false
  );
  assert.equal(
    evaluateAssertion(
      { type: "no_slop", maxMatches: 0, ignorePhrases: ["game-changer"] },
      { output: "This tool is a game-changer." }
    ).passed,
    true
  );
});

await test("assertions: offline similarity scores paraphrases high and unrelated text low", () => {
  const ref = "Additional seats added mid-cycle on annual contracts are prorated for remaining days.";
  const close = "Extra seats added mid-cycle on annual contracts are prorated for the remaining days in the term.";
  const far = "The weather in Karachi is sunny with light coastal wind.";

  const simClose = computeSimilarity(close, ref);
  const simFar = computeSimilarity(far, ref);
  assert.ok(simClose.score > 0.7, `expected close similarity > 0.7, got ${simClose.score}`);
  assert.ok(simFar.score < 0.2, `expected far similarity < 0.2, got ${simFar.score}`);
});

await test("assertions: budget checks max_tokens, max_latency_ms, max_cost_usd", () => {
  const ctx = { output: "ok", usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 }, latencyMs: 300, costUsd: 0.002 };
  const ev = evaluateAll(
    [
      { type: "max_tokens", value: 25, field: "output" },
      { type: "max_tokens", value: 60, field: "total" },
      { type: "max_latency_ms", value: 500 },
      { type: "max_cost_usd", value: 0.005 },
    ],
    ctx
  );
  assert.equal(ev.passed, false);
  assert.equal(ev.passCount, 3);
  assert.equal(ev.failCount, 1);
});

// 3. Cassette Store & Hashing
await test("cassette: canonical SHA-256 hashing is key-order independent and replays offline", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "prompt-diff-cas-"));
  try {
    const reqA = { model: "gpt-4.1-mini", systemPrompt: "sys", messages: [{ content: "hi", role: "user" }], temperature: 0 };
    const reqB = { temperature: 0, messages: [{ role: "user", content: "hi" }], systemPrompt: "sys", model: "gpt-4.1-mini" };
    assert.equal(canonicalize(reqA), canonicalize(reqB));
    assert.equal(computeRequestHash(reqA), computeRequestHash(reqB));

    const store = new CassetteStore(tmp);
    assert.equal(store.has(reqA), false);

    store.set(reqA, { output: "hello world", toolCalls: [], usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 }, latencyMs: 42 }, { caseId: "c1" });
    assert.equal(store.has(reqB), true);

    const replayed = await executeRequest({ request: reqB, mode: "replay", cassetteStore: store, caseId: "c1" });
    assert.equal(replayed.source, "cassette");
    assert.equal(replayed.output, "hello world");

    await assert.rejects(
      () => executeRequest({ request: { ...reqA, model: "other" }, mode: "replay", cassetteStore: store, caseId: "c2" }),
      /Cassette miss/
    );

    const pruned = store.prune([]);
    assert.equal(pruned.length, 1);
    assert.equal(store.list().length, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// 4. Providers
await test("providers: inferProvider and deterministic mock mode", async () => {
  assert.equal(inferProvider("claude-sonnet-4-5"), "anthropic");
  assert.equal(inferProvider("grok-3"), "xai");
  assert.equal(inferProvider("ollama/llama3.2"), "ollama");
  assert.equal(inferProvider("gpt-4.1-mini"), "openai");

  const mocked = callMock({
    model: "mock",
    messages: [{ role: "user", content: "Ping" }],
    mockResponse: { output: "Pong", toolCalls: [{ name: "ping", args: {} }] },
  });
  assert.equal(mocked.output, "Pong");
  assert.equal(mocked.toolCalls.length, 1);
  assert.equal(mocked.source, "mock");
});

// 5. Diff Engine & Word Diff
await test("diff: wordDiff and compareSnapshots detect regressions, fixes, and metric deltas", () => {
  const segs = wordDiff("Refund processed in 5 days.", "Refund processed in 3 business days.");
  assert.ok(segs.some((s) => s.type === "del" && s.value.includes("5")));
  assert.ok(segs.some((s) => s.type === "add" && s.value.includes("3 business")));

  const baseline = {
    suiteName: "demo",
    model: "gpt-4.1-mini",
    timestamp: "2026-12-25T10:00:00Z",
    summary: { total: 2, passed: 1, failed: 1, passRate: 50, totalTokens: 100, totalCostUsd: 0.001, costPer1kRunsUsd: 1, avgLatencyMs: 200, avgSlopScore: 0 },
    cases: [
      { id: "c1", passed: true, output: "clean answer", usage: { inputTokens: 30, outputTokens: 20, totalTokens: 50 }, costUsd: 0.0005, latencyMs: 200, slopScore: 0, assertions: [] },
      { id: "c2", passed: false, output: "broken", usage: { inputTokens: 30, outputTokens: 20, totalTokens: 50 }, costUsd: 0.0005, latencyMs: 200, slopScore: 25, assertions: [] },
    ],
  };
  const candidate = {
    suiteName: "demo",
    model: "gpt-4.1-mini",
    timestamp: "2026-12-25T11:00:00Z",
    summary: { total: 2, passed: 1, failed: 1, passRate: 50, totalTokens: 140, totalCostUsd: 0.0015, costPer1kRunsUsd: 1.5, avgLatencyMs: 250, avgSlopScore: 10 },
    cases: [
      { id: "c1", passed: false, output: "delve into answer", usage: { inputTokens: 30, outputTokens: 50, totalTokens: 80 }, costUsd: 0.0009, latencyMs: 260, slopScore: 20, assertions: [] },
      { id: "c2", passed: true, output: "fixed answer", usage: { inputTokens: 30, outputTokens: 30, totalTokens: 60 }, costUsd: 0.0006, latencyMs: 240, slopScore: 0, assertions: [] },
    ],
  };

  const diff = compareSnapshots(baseline, candidate);
  assert.equal(diff.summary.regressions, 1);
  assert.equal(diff.summary.fixes, 1);
  assert.equal(diff.summary.tokenDelta, 40);
  assert.equal(diff.cases.find((c) => c.id === "c1").status, "regression");
  assert.equal(diff.cases.find((c) => c.id === "c2").status, "fix");
});

// 6. HTML Report Generation + Inline JS Syntax Validation
await test("report-html: renders valid self-contained HTML with syntax-checked inline JS and XSS escaping", async () => {
  const suite = loadSuite(EXAMPLE_SUITE);
  const run = await runSuite(suite, { mode: "replay" });
  const runHtml = renderRunHtml(run);
  assertHtmlInlineScriptValid(runHtml);
  assert.ok(runHtml.includes("b2b-support-agent-v1"));

  // Test XSS / </script> escape safety
  const xssCandidate = structuredClone(run);
  xssCandidate.cases[0].output = "</script><script>alert(1)</script>";
  const diff = compareSnapshots(run, xssCandidate);
  const diffHtml = renderDiffHtml(diff);
  assertHtmlInlineScriptValid(diffHtml);
  assert.ok(!diffHtml.includes("</script><script>alert(1)"));
});

// 7. Git-Diff across real commits
await test("diff: compareGitRefs diffs a suite across two real Git commits", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "prompt-diff-git-"));
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: tmp, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@atharbuilds.com"], { cwd: tmp, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: tmp, stdio: "ignore" });

    const suiteV1 = {
      name: "git-eval",
      model: "mock",
      cases: [
        {
          id: "greet",
          input: "Say hi",
          mockResponse: { output: "Hello, how can I help?", latencyMs: 10 },
          assertions: [{ type: "contains", value: "Hello" }, { type: "no_slop" }],
        },
      ],
    };
    writeFileSync(join(tmp, "suite.json"), JSON.stringify(suiteV1, null, 2));
    execFileSync("git", ["add", "suite.json"], { cwd: tmp, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "v1"], { cwd: tmp, stdio: "ignore" });

    const suiteV2 = {
      ...suiteV1,
      cases: [
        {
          id: "greet",
          input: "Say hi",
          mockResponse: { output: "I hope this email finds you well! Let's delve into it.", latencyMs: 15 },
          assertions: [{ type: "contains", value: "Hello" }, { type: "no_slop" }],
        },
      ],
    };
    writeFileSync(join(tmp, "suite.json"), JSON.stringify(suiteV2, null, 2));
    execFileSync("git", ["add", "suite.json"], { cwd: tmp, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "v2 regression"], { cwd: tmp, stdio: "ignore" });

    const { diff } = await compareGitRefs({
      baseRef: "HEAD~1",
      headRef: "HEAD",
      suitePath: "suite.json",
      mode: "mock",
      cwd: tmp,
    });
    assert.equal(diff.summary.regressions, 1);
    assert.equal(diff.cases[0].status, "regression");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// 8. End-to-End CLI tests
await test("cli: example suite replays offline at $0 with exit code 0 and writes HTML/JSON", () => {
  const tmp = mkdtempSync(join(tmpdir(), "prompt-diff-cli-"));
  try {
    const outJson = join(tmp, "run.json");
    const outHtml = join(tmp, "run.html");
    const res = runCli(["run", EXAMPLE_SUITE, "--mode", "replay", "--out", outJson, "--html", outHtml]);
    assert.equal(res.status, 0, `CLI failed: ${res.stderr}${res.stdout}`);
    const snap = JSON.parse(readFileSync(outJson, "utf8"));
    assert.equal(snap.summary.total, 5);
    assert.equal(snap.summary.passed, 5);
    assert.equal(snap.summary.failed, 0);
    assertHtmlInlineScriptValid(readFileSync(outHtml, "utf8"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

await test("cli: init scaffolds working suite + compare --fail-on-regression enforces exit code 1", () => {
  const tmp = mkdtempSync(join(tmpdir(), "prompt-diff-init-"));
  try {
    const initRes = runCli(["init", tmp]);
    assert.equal(initRes.status, 0, initRes.stderr);

    const baseOut = join(tmp, "base.json");
    const runRes = runCli(["run", join(tmp, "eval-suite.json"), "--mode", "replay", "--out", baseOut]);
    assert.equal(runRes.status, 0, runRes.stdout + runRes.stderr);

    // Create a regressed candidate snapshot
    const cand = JSON.parse(readFileSync(baseOut, "utf8"));
    cand.cases[0].passed = false;
    cand.summary.passed -= 1;
    cand.summary.failed += 1;
    cand.summary.passRate = 50;
    const candOut = join(tmp, "cand.json");
    writeFileSync(candOut, JSON.stringify(cand, null, 2));

    const diffHtml = join(tmp, "diff.html");
    const cmpFail = runCli(["compare", baseOut, candOut, "--html", diffHtml, "--fail-on-regression"]);
    assert.equal(cmpFail.status, 1, "Expected exit code 1 on regression");
    assertHtmlInlineScriptValid(readFileSync(diffHtml, "utf8"));

    const cmpOk = runCli(["compare", baseOut, baseOut, "--fail-on-regression"]);
    assert.equal(cmpOk.status, 0, "Expected exit code 0 with zero regressions");

    const modelsRes = runCli(["models", "--json"]);
    assert.equal(modelsRes.status, 0);
    assert.ok(JSON.parse(modelsRes.stdout).length >= 15);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`\nTest summary: ${passed} passed, ${failed} failed (total ${passed + failed})\n`);
if (failed > 0) process.exit(1);
