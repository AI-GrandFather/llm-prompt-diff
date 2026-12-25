# llm-prompt-diff

[![CI](https://github.com/AI-GrandFather/llm-prompt-diff/actions/workflows/ci.yml/badge.svg)](https://github.com/AI-GrandFather/llm-prompt-diff/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-blue)](./package.json)
[![npm](https://img.shields.io/npm/v/llm-prompt-diff)](https://www.npmjs.com/package/llm-prompt-diff)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](./LICENSE)

**Git-native prompt & AI-agent regression runner with $0 offline VCR cassette replay, token-cost profiling, deterministic assertions, and interactive HTML diff reports.**

Zero external npm dependencies. Pure ESM Node.js (20+). No paid eval SaaS, no LLM-as-a-judge API bills in CI.

---

![Terminal demo of llm-prompt-diff](docs/demo.svg)

Run it without cloning or installing (Node.js 20 or newer):

```bash
npx llm-prompt-diff run support-agent-suite.json --mode replay
```

[What changed in the latest version](CHANGELOG.md)

## Why This Exists

Prompt edits break production agents silently: a two-line tweak to your system prompt inflates output tokens by 40%, drops a required JSON field, triggers a forbidden tool call, or introduces generic AI filler.

`llm-prompt-diff` treats prompts like code:
- **Record once, replay at $0 in CI** — SHA-256 content-addressed VCR cassettes (`.cassettes/*.json`) make CI runs deterministic, instant, and completely offline.
- **Deterministic assertions** — JSON Schema validation, exact/subset agent `tool_calls` checks, built-in `no_slop` cliché detection, offline token-Jaccard + n-gram cosine `similarity`, plus token/latency/cost budgets.
- **Git-native diffs** — Run `prompt-diff git-diff main HEAD --suite eval.json` to inspect regressions, fixes, word-level output diffs, and projected cost per 1,000 runs.
- **Self-contained HTML reports** — Single-file interactive report with side-by-side & inline word diff views, regression filter tabs, and token sparkbars (zero external CDNs).

---

## Quick Start ($0 Offline Demo)

Clone and run the included B2B support-agent suite immediately using its pre-recorded cassettes—no API key required:

```bash
git clone https://github.com/AI-GrandFather/llm-prompt-diff.git
cd llm-prompt-diff
node bin/prompt-diff.mjs run examples/support-agent-suite.json --mode replay --html report.html
```

Or scaffold a new suite in your own repository:

```bash
npx llm-prompt-diff init ./evals
npx llm-prompt-diff run ./evals/eval-suite.json --mode replay
```

---

## CLI Commands

| Command | Description |
| :--- | :--- |
| `prompt-diff init [dir]` | Scaffold a starter eval suite with pre-recorded cassettes |
| `prompt-diff run <suite.json> [opts]` | Run an eval suite (`--mode replay\|record\|live\|mock`, `--out`, `--html`, `--tag`, `--case`) |
| `prompt-diff compare <base.json> <head.json>` | Compare two saved run snapshots (`--html`, `--fail-on-regression`, `--max-cost-increase-pct`) |
| `prompt-diff git-diff <base-ref> <head-ref> --suite <path>` | Load and diff a suite across two Git refs via `git show` |
| `prompt-diff models` | Print the built-in model token pricing table and the date it was checked |

Prices change often. Pass `--pricing prices.json` to any command to use your own, in US dollars per million tokens: `{"my-model": {"input": 1, "output": 4}}`.

### CI Gate Example

```bash
# 1. Run baseline vs candidate snapshots and fail CI on regressions or >15% cost jump
prompt-diff compare baseline.json candidate.json \
  --html diff-report.html \
  --fail-on-regression \
  --max-cost-increase-pct 15
```

---

## Supported Assertions

| Type | What It Checks |
| :--- | :--- |
| `contains` / `not_contains` | Substring match (optional `caseSensitive: true`) |
| `regex` | Regular expression match (optional `flags`, `negate: true`) |
| `json_valid` | Valid JSON output (auto-extracts fenced ```json blocks) |
| `json_schema` | Recursive JSON Schema validator (`type`, `required`, `properties`, `additionalProperties`, `items`, `enum`, `const`, `minimum`/`maximum`, `minLength`/`maxLength`, `pattern`, `minItems`/`maxItems`, `uniqueItems`, `anyOf`/`oneOf`/`allOf`) |
| `tool_calls` | Agent tool-call sequence (`mode: "exact" \| "subset" \| "none"`, `ordered`, `args`, `argsContains`, `argsSchema`, `forbidden`) |
| `no_slop` | Built-in AI cliché detector (38 default phrases + `extraPhrases` / `ignorePhrases` / `maxMatches`) |
| `similarity` | Offline token Jaccard + word/char n-gram TF cosine similarity against a `reference` answer |
| `max_tokens` | Token budget on `output`, `input`, or `total` tokens |
| `max_latency_ms` | Latency budget in milliseconds |
| `max_cost_usd` | Per-case USD cost budget |

---

## Providers & Modes

Zero-dependency `fetch` adapters are built in:

- **OpenAI-compatible** (`openai`, `xai`/`grok`, `groq`, `openrouter`, `together`, `vllm`) via `/v1/chat/completions`
- **Anthropic Messages API** (`anthropic`) via `/v1/messages`
- **Local Ollama ($0)** (`ollama`) via `http://localhost:11434/api/chat`
- **Mock / Cassette** (`mock`, `replay`) for instant deterministic local & CI runs

Execution modes:
- `--mode replay` — Reads matching SHA-256 cassette from `.cassettes/`. Zero network calls, $0 cost.
- `--mode record` — Calls the live provider and writes deterministic cassettes to `.cassettes/`.
- `--mode live` — Calls the live provider without writing cassettes.
- `--mode mock` — Uses per-case `mockResponse` or deterministic local fallback.

---

## Programmatic API

```js
import { loadSuite, runSuite, compareSnapshots, renderDiffHtml } from "llm-prompt-diff";

const suite = loadSuite("./examples/support-agent-suite.json");
const run = await runSuite(suite, { mode: "replay" });
console.log(run.summary);
```

---

## Architecture

```
bin/prompt-diff.mjs     CLI entry point
src/tokenizer.mjs       BPE-approximation token counter + multi-provider cost calculator
src/assertions.mjs      Deterministic assertion engine (JSON Schema, tool_calls, no_slop, similarity)
src/cassette.mjs        SHA-256 content-addressed VCR cassette store
src/providers.mjs       Zero-dep fetch adapters (OpenAI, Anthropic, Ollama, Mock)
src/runner.mjs          Suite loader & bounded-concurrency eval runner
src/diff.mjs            Snapshot & git-ref diffing + LCS word-level inline diff
src/report-html.mjs     Self-contained interactive HTML diff & run report
```

---

## License

MIT © 2026 [Mian Muhammad Athar](https://atharbuilds.com)
