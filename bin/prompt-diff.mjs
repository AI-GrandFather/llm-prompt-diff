#!/usr/bin/env node
/**
 * llm-prompt-diff CLI
 * Git-native prompt & AI-agent regression runner with $0 offline cassette replay.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CassetteStore } from "../src/cassette.mjs";
import { compareGitRefs, compareSnapshots } from "../src/diff.mjs";
import { renderDiffHtml, renderRunHtml } from "../src/report-html.mjs";
import { loadSuite, normalizeCaseRequest, runSuite } from "../src/runner.mjs";
import { formatUsd, listModels, overridePricing, PRICING_UPDATED } from "../src/tokenizer.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8"));

const HELP_TEXT = `llm-prompt-diff v${PKG.version}
Git-native prompt & AI-agent regression runner with $0 offline cassette replay.

Usage:
  prompt-diff init [dir]
  prompt-diff run <suite.json> [options]
  prompt-diff compare <base.json> <head.json> [options]
  prompt-diff git-diff <base-ref> <head-ref> --suite <path> [options]
  prompt-diff models

Commands:
  init [dir]                 Scaffold a starter eval suite with recorded cassettes
  run <suite.json>           Execute an eval suite and check assertions
  compare <base> <head>      Diff two saved run snapshots
  git-diff <base> <head>     Run & diff a suite across two Git refs using git show
  models                     Print built-in model token pricing table

Options:
  --pricing <file>           JSON price overrides, e.g. {"my-model":{"input":1,"output":4}}
  --mode <m>                 replay | record | live | mock (default: replay)
  --out <file.json>          Write JSON snapshot or diff report to file
  --html <file.html>         Write self-contained interactive HTML report
  --cassettes <dir>          Override cassettes directory
  --suite <path>             Suite path for git-diff
  --tag <name>               Filter cases by tag (run)
  --case <id>                Run a single case by id (run)
  --concurrency <n>          Max parallel cases (default: 4)
  --fail-on-regression       Exit 1 if any PASS -> FAIL regression is detected
  --max-cost-increase-pct N  Exit 1 if total cost increases by more than N%
  --json                     Print raw JSON to stdout
  -h, --help                 Show this help
  -v, --version              Show version
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "-v" || arg === "--version") {
      flags.version = true;
    } else if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        const boolFlags = new Set(["fail-on-regression", "json", "help", "version"]);
        if (!boolFlags.has(key) && next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { command: positionals[0] || "", args: positionals.slice(1), flags };
}

function writeOut(filePath, content) {
  const abs = resolve(filePath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function printRunSummary(snapshot) {
  const s = snapshot.summary;
  console.log(`\nSuite: ${snapshot.suiteName}  [mode=${snapshot.mode}, model=${snapshot.model}]`);
  console.log("-".repeat(72));
  for (const c of snapshot.cases) {
    const badge = c.passed ? "PASS" : "FAIL";
    const tok = `${c.usage.inputTokens}in/${c.usage.outputTokens}out`;
    console.log(`  [${badge}] ${c.id.padEnd(28)} ${tok.padEnd(14)} ${formatUsd(c.costUsd).padEnd(10)} ${c.latencyMs}ms`);
    if (!c.passed) {
      for (const a of c.assertions.filter((x) => !x.passed)) {
        console.log(`         -> ${a.type}: ${a.message}`);
      }
    }
  }
  console.log("-".repeat(72));
  console.log(
    `Result: ${s.passed}/${s.total} passed (${s.passRate}%) | Tokens: ${s.totalTokens} | Cost/1k runs: $${s.costPer1kRunsUsd.toFixed(4)} | Avg slop: ${s.avgSlopScore}\n`
  );
}

function printDiffSummary(diff) {
  const s = diff.summary;
  console.log(`\nDiff: ${diff.suiteName}`);
  console.log("-".repeat(72));
  for (const c of diff.cases) {
    const tag = c.status.toUpperCase().padEnd(14);
    const tokDelta = c.deltas.totalTokens >= 0 ? `+${c.deltas.totalTokens}` : `${c.deltas.totalTokens}`;
    console.log(`  [${tag}] ${c.id.padEnd(26)} tok:${tokDelta.padEnd(7)} slop:${c.deltas.slopScore}`);
  }
  console.log("-".repeat(72));
  console.log(
    `Summary: ${s.regressions} regressions, ${s.fixes} fixes, passRate ${s.passRateDelta >= 0 ? "+" : ""}${s.passRateDelta}% | Tokens ${s.tokenDelta >= 0 ? "+" : ""}${s.tokenDelta} (${s.tokenDeltaPct}%) | Cost/1k ${s.costPer1kDeltaUsd >= 0 ? "+" : ""}$${s.costPer1kDeltaUsd.toFixed(4)}\n`
  );
}

function cmdInit(targetDir = ".") {
  const dir = resolve(targetDir);
  mkdirSync(dir, { recursive: true });
  const suitePath = join(dir, "eval-suite.json");
  const cassettesDir = join(dir, ".cassettes");

  const sampleSuite = {
    name: "starter-support-eval",
    description: "Starter offline prompt regression suite",
    model: "gpt-4.1-mini",
    temperature: 0,
    systemPrompt: "You are a concise, accurate customer support assistant. Avoid filler clichés.",
    cassettesDir: ".cassettes",
    cases: [
      {
        id: "refund-policy",
        description: "Explains 30-day refund window clearly without slop",
        input: "What is your refund policy for annual plans?",
        assertions: [
          { type: "contains", value: "30 days" },
          { type: "no_slop", maxMatches: 0 },
          { type: "max_tokens", value: 120 },
        ],
      },
      {
        id: "ticket-json",
        description: "Returns valid structured triage JSON",
        input: "Classify this ticket as JSON with category and priority (1-5): 'Invoice #992 charged twice'",
        assertions: [
          { type: "json_valid" },
          {
            type: "json_schema",
            schema: {
              type: "object",
              required: ["category", "priority"],
              properties: {
                category: { type: "string", enum: ["billing", "bug", "feature"] },
                priority: { type: "integer", minimum: 1, maximum: 5 },
              },
            },
          },
        ],
      },
    ],
  };

  writeFileSync(suitePath, JSON.stringify(sampleSuite, null, 2) + "\n", "utf8");

  const store = new CassetteStore(cassettesDir);
  const loaded = loadSuite(suitePath);
  const sampleResponses = {
    "refund-policy": {
      output: "Annual plans are eligible for a full refund within 30 days of purchase. Contact billing@example.com with your invoice number.",
      toolCalls: [],
      usage: { inputTokens: 38, outputTokens: 24, totalTokens: 62 },
      latencyMs: 210,
    },
    "ticket-json": {
      output: JSON.stringify({ category: "billing", priority: 2 }),
      toolCalls: [],
      usage: { inputTokens: 49, outputTokens: 12, totalTokens: 61 },
      latencyMs: 185,
    },
  };

  for (const c of loaded.cases) {
    const req = normalizeCaseRequest(loaded, c);
    store.set(req, sampleResponses[c.id], { caseId: c.id });
  }

  console.log(`Initialized starter suite at ${suitePath} with 2 recorded cassettes in ${cassettesDir}`);
  console.log(`Run it offline at $0:\n  prompt-diff run ${suitePath} --mode replay`);
}

async function main() {
  const { command, args, flags } = parseArgs(process.argv.slice(2));

  if (flags.version) {
    console.log(PKG.version);
    return;
  }
  if (flags.help || !command) {
    console.log(HELP_TEXT);
    return;
  }

  if (flags.pricing) {
    overridePricing(JSON.parse(readFileSync(resolve(String(flags.pricing)), "utf8")));
  }

  if (command === "models") {
    const rows = listModels();
    if (flags.json) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    console.log("Model".padEnd(22) + "Provider".padEnd(13) + "Input $/1M".padEnd(13) + "Output $/1M");
    console.log("-".repeat(60));
    for (const r of rows) {
      console.log(
        r.name.padEnd(22) + r.provider.padEnd(13) + `$${r.inputPer1M.toFixed(2)}`.padEnd(13) + `$${r.outputPer1M.toFixed(2)}`
      );
    }
    console.log(`\nList prices checked ${PRICING_UPDATED}. Override with --pricing <file.json>.`);
    return;
  }

  if (command === "init") {
    cmdInit(args[0] || ".");
    return;
  }

  if (command === "run") {
    const suitePath = args[0];
    if (!suitePath) {
      console.error("Error: missing <suite.json> path.");
      process.exit(2);
    }
    const suite = loadSuite(suitePath);
    const snapshot = await runSuite(suite, {
      mode: flags.mode || "replay",
      cassettesDir: flags.cassettes,
      concurrency: flags.concurrency ? Number(flags.concurrency) : 4,
      filterTag: flags.tag,
      filterId: flags.case,
    });

    if (flags.out) writeOut(flags.out, JSON.stringify(snapshot, null, 2) + "\n");
    if (flags.html) writeOut(flags.html, renderRunHtml(snapshot));

    if (flags.json) {
      console.log(JSON.stringify(snapshot, null, 2));
    } else {
      printRunSummary(snapshot);
    }

    if (snapshot.summary.failed > 0) process.exit(1);
    return;
  }

  if (command === "compare") {
    const [basePath, headPath] = args;
    if (!basePath || !headPath) {
      console.error("Error: usage: prompt-diff compare <base.json> <head.json>");
      process.exit(2);
    }
    const baseline = JSON.parse(readFileSync(resolve(basePath), "utf8"));
    const candidate = JSON.parse(readFileSync(resolve(headPath), "utf8"));
    const diff = compareSnapshots(baseline, candidate);

    if (flags.out) writeOut(flags.out, JSON.stringify(diff, null, 2) + "\n");
    if (flags.html) writeOut(flags.html, renderDiffHtml(diff));

    if (flags.json) {
      console.log(JSON.stringify(diff, null, 2));
    } else {
      printDiffSummary(diff);
    }

    if (flags["fail-on-regression"] && diff.summary.regressions > 0) {
      process.exit(1);
    }
    if (flags["max-cost-increase-pct"] !== undefined) {
      const limit = Number(flags["max-cost-increase-pct"]);
      if (diff.summary.costDeltaPct > limit) {
        console.error(`Cost increased by ${diff.summary.costDeltaPct}% (limit: ${limit}%).`);
        process.exit(1);
      }
    }
    return;
  }

  if (command === "git-diff") {
    const [baseRef, headRef] = args;
    if (!baseRef || !headRef || !flags.suite) {
      console.error("Error: usage: prompt-diff git-diff <base-ref> <head-ref> --suite <path>");
      process.exit(2);
    }
    const { diff } = await compareGitRefs({
      baseRef,
      headRef,
      suitePath: flags.suite,
      mode: flags.mode || "replay",
      cassettesDir: flags.cassettes,
    });

    if (flags.out) writeOut(flags.out, JSON.stringify(diff, null, 2) + "\n");
    if (flags.html) writeOut(flags.html, renderDiffHtml(diff));

    if (flags.json) {
      console.log(JSON.stringify(diff, null, 2));
    } else {
      printDiffSummary(diff);
    }

    if (flags["fail-on-regression"] && diff.summary.regressions > 0) {
      process.exit(1);
    }
    return;
  }

  console.error(`Unknown command "${command}". Run "prompt-diff --help" for usage.`);
  process.exit(2);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
