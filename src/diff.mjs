/**
 * Snapshot & Git-ref comparison engine: regressions, fixes, metric deltas,
 * and LCS word-level inline diff.
 */

import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, posix, relative, resolve } from "node:path";
import { resolveSuiteObject, runSuite } from "./runner.mjs";
import { roundUsd } from "./tokenizer.mjs";

/**
 * Tokenize text into words + whitespace for clean inline diffing.
 */
function splitWords(text) {
  if (!text) return [];
  return String(text).match(/\S+|\s+/g) || [];
}

/**
 * Compute word-level inline diff using Longest Common Subsequence (LCS).
 * Falls back to line-level diff for very large outputs (> 1500 tokens) to stay O(n) fast.
 */
export function wordDiff(baseText, headText) {
  const aStr = String(baseText ?? "");
  const bStr = String(headText ?? "");
  if (aStr === bStr) {
    return aStr ? [{ type: "equal", value: aStr }] : [];
  }

  let a = splitWords(aStr);
  let b = splitWords(bStr);

  if (a.length * b.length > 400_000) {
    a = aStr.split(/(\r?\n)/);
    b = bStr.split(/(\r?\n)/);
  }

  const m = a.length;
  const n = b.length;

  // Trim common prefix & suffix for speed
  let prefix = 0;
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) prefix += 1;

  let suffix = 0;
  while (suffix < m - prefix && suffix < n - prefix && a[m - 1 - suffix] === b[n - 1 - suffix]) {
    suffix += 1;
  }

  const midA = a.slice(prefix, m - suffix);
  const midB = b.slice(prefix, n - suffix);
  const mm = midA.length;
  const nn = midB.length;

  const segments = [];
  const push = (type, value) => {
    if (!value) return;
    const last = segments[segments.length - 1];
    if (last && last.type === type) {
      last.value += value;
    } else {
      segments.push({ type, value });
    }
  };

  if (prefix > 0) push("equal", a.slice(0, prefix).join(""));

  if (mm === 0 && nn > 0) {
    push("add", midB.join(""));
  } else if (nn === 0 && mm > 0) {
    push("del", midA.join(""));
  } else if (mm > 0 && nn > 0) {
    // Build LCS DP table
    const dp = Array.from({ length: mm + 1 }, () => new Uint32Array(nn + 1));
    for (let i = mm - 1; i >= 0; i--) {
      for (let j = nn - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < mm && j < nn) {
      if (midA[i] === midB[j]) {
        push("equal", midA[i]);
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        push("del", midA[i]);
        i += 1;
      } else {
        push("add", midB[j]);
        j += 1;
      }
    }
    while (i < mm) {
      push("del", midA[i]);
      i += 1;
    }
    while (j < nn) {
      push("add", midB[j]);
      j += 1;
    }
  }

  if (suffix > 0) push("equal", a.slice(m - suffix).join(""));
  return segments;
}

function pctDelta(baseVal, headVal) {
  if (baseVal === 0) return headVal === 0 ? 0 : 100;
  return Math.round(((headVal - baseVal) / baseVal) * 10000) / 100;
}

/**
 * Compare two eval run snapshots and produce a structured diff report.
 */
export function compareSnapshots(baseline, candidate) {
  const baseMap = new Map((baseline.cases || []).map((c) => [c.id, c]));
  const headMap = new Map((candidate.cases || []).map((c) => [c.id, c]));
  const allIds = [...new Set([...baseMap.keys(), ...headMap.keys()])];

  const caseDiffs = [];
  let regressions = 0;
  let fixes = 0;
  let unchangedPass = 0;
  let unchangedFail = 0;
  let added = 0;
  let removed = 0;

  for (const id of allIds) {
    const b = baseMap.get(id) || null;
    const h = headMap.get(id) || null;

    let status;
    if (b && h) {
      if (b.passed && !h.passed) {
        status = "regression";
        regressions += 1;
      } else if (!b.passed && h.passed) {
        status = "fix";
        fixes += 1;
      } else if (b.passed && h.passed) {
        status = "unchanged_pass";
        unchangedPass += 1;
      } else {
        status = "unchanged_fail";
        unchangedFail += 1;
      }
    } else if (!b && h) {
      status = "added";
      added += 1;
    } else {
      status = "removed";
      removed += 1;
    }

    const baseTokens = b?.usage?.totalTokens || 0;
    const headTokens = h?.usage?.totalTokens || 0;
    const baseCost = b?.costUsd || 0;
    const headCost = h?.costUsd || 0;
    const baseLatency = b?.latencyMs || 0;
    const headLatency = h?.latencyMs || 0;
    const baseSlop = b?.slopScore || 0;
    const headSlop = h?.slopScore || 0;

    caseDiffs.push({
      id,
      description: h?.description || b?.description || "",
      status,
      baseline: b,
      candidate: h,
      outputChanged: (b?.output || "") !== (h?.output || ""),
      outputDiff: wordDiff(b?.output || "", h?.output || ""),
      deltas: {
        inputTokens: (h?.usage?.inputTokens || 0) - (b?.usage?.inputTokens || 0),
        outputTokens: (h?.usage?.outputTokens || 0) - (b?.usage?.outputTokens || 0),
        totalTokens: headTokens - baseTokens,
        totalTokensPct: pctDelta(baseTokens, headTokens),
        costUsd: roundUsd(headCost - baseCost),
        costPct: pctDelta(baseCost, headCost),
        latencyMs: headLatency - baseLatency,
        slopScore: Math.round((headSlop - baseSlop) * 10) / 10,
      },
    });
  }

  const bs = baseline.summary || {};
  const hs = candidate.summary || {};

  return {
    schemaVersion: 1,
    suiteName: candidate.suiteName || baseline.suiteName || "unnamed-suite",
    comparedAt: new Date().toISOString(),
    baselineMeta: {
      model: baseline.model,
      gitRef: baseline.gitRef || null,
      timestamp: baseline.timestamp,
      summary: bs,
    },
    candidateMeta: {
      model: candidate.model,
      gitRef: candidate.gitRef || null,
      timestamp: candidate.timestamp,
      summary: hs,
    },
    summary: {
      totalCases: allIds.length,
      regressions,
      fixes,
      unchangedPass,
      unchangedFail,
      added,
      removed,
      passRateDelta: Math.round(((hs.passRate || 0) - (bs.passRate || 0)) * 100) / 100,
      tokenDelta: (hs.totalTokens || 0) - (bs.totalTokens || 0),
      tokenDeltaPct: pctDelta(bs.totalTokens || 0, hs.totalTokens || 0),
      costDeltaUsd: roundUsd((hs.totalCostUsd || 0) - (bs.totalCostUsd || 0)),
      costPer1kDeltaUsd: roundUsd((hs.costPer1kRunsUsd || 0) - (bs.costPer1kRunsUsd || 0), 4),
      costDeltaPct: pctDelta(bs.totalCostUsd || 0, hs.totalCostUsd || 0),
      latencyDeltaMs: (hs.avgLatencyMs || 0) - (bs.avgLatencyMs || 0),
      slopDelta: Math.round(((hs.avgSlopScore || 0) - (bs.avgSlopScore || 0)) * 10) / 10,
    },
    cases: caseDiffs,
  };
}

/**
 * Safely read a file from a Git ref via execFileSync (no shell interpolation).
 */
export function gitShowFile(ref, repoRelPath, cwd = process.cwd()) {
  const gitPath = repoRelPath.split("\\").join("/");
  return execFileSync("git", ["show", `${ref}:${gitPath}`], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * Run a suite at two Git refs (using git show) and compare the snapshots.
 */
export async function compareGitRefs({
  baseRef,
  headRef,
  suitePath,
  mode = "replay",
  cassettesDir = null,
  cwd = process.cwd(),
}) {
  const rawRepoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const repoRoot = realpathSync(rawRepoRoot);

  const resolvedSuite = resolve(cwd, suitePath);
  const absSuitePath = existsSync(resolvedSuite)
    ? realpathSync(resolvedSuite)
    : resolve(realpathSync(dirname(resolvedSuite)), basename(resolvedSuite));
  const relSuitePath = relative(repoRoot, absSuitePath).split("\\").join("/");
  const relSuiteDir = posix.dirname(relSuitePath);
  const effectiveCassettesDir = cassettesDir
    ? resolve(cwd, cassettesDir)
    : resolve(dirname(absSuitePath), ".cassettes");

  const loadAtRef = (ref) => {
    const rawText = gitShowFile(ref, relSuitePath, repoRoot);
    const rawObj = JSON.parse(rawText);
    return resolveSuiteObject(rawObj, {
      suiteDir: dirname(absSuitePath),
      suitePath: `${ref}:${relSuitePath}`,
      readRelativeFile: (relFile) => {
        const joined = relSuiteDir === "." ? relFile : posix.join(relSuiteDir, relFile);
        return gitShowFile(ref, joined, repoRoot);
      },
    });
  };

  const baseSuite = loadAtRef(baseRef);
  const headSuite = loadAtRef(headRef);

  const baseline = await runSuite(baseSuite, {
    mode,
    cassettesDir: effectiveCassettesDir,
    gitRef: baseRef,
  });
  const candidate = await runSuite(headSuite, {
    mode,
    cassettesDir: effectiveCassettesDir,
    gitRef: headRef,
  });
  const diff = compareSnapshots(baseline, candidate);

  return { baseline, candidate, diff };
}
