/**
 * Self-contained interactive HTML report generator (zero external CDNs).
 * Supports both diff reports (baseline vs candidate) and single run snapshots.
 */

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function normalizeToDiffModel(report, kind) {
  if (kind === "diff") return report;
  const s = report.summary || {};
  return {
    kind: "run",
    suiteName: report.suiteName || "unnamed-suite",
    comparedAt: report.timestamp,
    baselineMeta: { model: report.model, gitRef: report.gitRef, summary: s },
    candidateMeta: { model: report.model, gitRef: report.gitRef, summary: s },
    summary: {
      totalCases: s.total || 0,
      regressions: 0,
      fixes: 0,
      unchangedPass: s.passed || 0,
      unchangedFail: s.failed || 0,
      added: 0,
      removed: 0,
      passRateDelta: 0,
      tokenDelta: 0,
      tokenDeltaPct: 0,
      costDeltaUsd: 0,
      costPer1kDeltaUsd: 0,
      costDeltaPct: 0,
      latencyDeltaMs: 0,
      slopDelta: 0,
    },
    cases: (report.cases || []).map((c) => ({
      id: c.id,
      description: c.description || "",
      status: c.passed ? "unchanged_pass" : "unchanged_fail",
      baseline: null,
      candidate: c,
      outputChanged: false,
      outputDiff: [{ type: "equal", value: c.output || "" }],
      deltas: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        totalTokensPct: 0,
        costUsd: 0,
        costPct: 0,
        latencyMs: 0,
        slopScore: 0,
      },
    })),
  };
}

const CLIENT_SCRIPT = "(function () {\n  var raw = document.getElementById('report-data').textContent;\n  var data = JSON.parse(raw);\n  var isRunOnly = data.kind === 'run';\n  var activeFilter = 'all';\n  var searchTerm = '';\n  var diffViewMode = isRunOnly ? 'inline' : 'side-by-side';\n\n  function esc(s) {\n    return String(s == null ? '' : s)\n      .replace(/&/g, '&amp;')\n      .replace(/</g, '&lt;')\n      .replace(/>/g, '&gt;')\n      .replace(/\"/g, '&quot;');\n  }\n\n  function fmtDelta(n, suffix) {\n    var suf = suffix || '';\n    if (n === 0) return '0' + suf;\n    return (n > 0 ? '+' : '') + n + suf;\n  }\n\n  function fmtUsd(n) {\n    if (!n) return '$0.00';\n    return '$' + Number(n).toFixed(4);\n  }\n\n  function badgeFor(status) {\n    var map = {\n      regression: ['REGRESSION', 'badge-reg'],\n      fix: ['FIX', 'badge-fix'],\n      unchanged_pass: ['PASS', 'badge-pass'],\n      unchanged_fail: ['FAIL', 'badge-fail'],\n      added: ['ADDED', 'badge-add'],\n      removed: ['REMOVED', 'badge-rem']\n    };\n    var entry = map[status] || [status, 'badge-pass'];\n    return '<span class=\"badge ' + entry[1] + '\">' + entry[0] + '</span>';\n  }\n\n  function renderInlineDiff(segments) {\n    if (!segments || !segments.length) return '<span class=\"muted\">(empty output)</span>';\n    return segments.map(function (seg) {\n      if (seg.type === 'add') return '<ins class=\"diff-add\">' + esc(seg.value) + '</ins>';\n      if (seg.type === 'del') return '<del class=\"diff-del\">' + esc(seg.value) + '</del>';\n      return '<span>' + esc(seg.value) + '</span>';\n    }).join('');\n  }\n\n  function renderAssertions(caseObj) {\n    if (!caseObj || !caseObj.assertions || !caseObj.assertions.length) {\n      return '<div class=\"muted\">No assertions</div>';\n    }\n    var rows = caseObj.assertions.map(function (a) {\n      var icon = a.passed ? '<span class=\"ok\">PASS</span>' : '<span class=\"err\">FAIL</span>';\n      return '<tr><td>' + icon + '</td><td><code>' + esc(a.type) + '</code></td><td>' + esc(a.message) + '</td></tr>';\n    }).join('');\n    return '<table class=\"assert-table\"><thead><tr><th>Status</th><th>Type</th><th>Details</th></tr></thead><tbody>' + rows + '</tbody></table>';\n  }\n\n  function renderTools(caseObj) {\n    if (!caseObj || !caseObj.toolCalls || !caseObj.toolCalls.length) return '';\n    var items = caseObj.toolCalls.map(function (tc) {\n      return '<li><code>' + esc(tc.name) + '(' + esc(JSON.stringify(tc.args || {})) + ')</code></li>';\n    }).join('');\n    return '<div class=\"tools-box\"><div class=\"sub-label\">Tool Calls</div><ul>' + items + '</ul></div>';\n  }\n\n  function matchesFilter(c) {\n    if (activeFilter === 'regressions' && c.status !== 'regression') return false;\n    if (activeFilter === 'fixes' && c.status !== 'fix') return false;\n    if (activeFilter === 'failed' && !(c.status === 'regression' || c.status === 'unchanged_fail')) return false;\n    if (activeFilter === 'passed' && !(c.status === 'fix' || c.status === 'unchanged_pass')) return false;\n    if (searchTerm) {\n      var hay = (c.id + ' ' + (c.description || '') + ' ' + (c.candidate ? c.candidate.output : '')).toLowerCase();\n      if (hay.indexOf(searchTerm) === -1) return false;\n    }\n    return true;\n  }\n\n  function renderSparkbars() {\n    var host = document.getElementById('sparkbars');\n    if (!host) return;\n    var maxTok = 1;\n    data.cases.forEach(function (c) {\n      var t1 = c.baseline && c.baseline.usage ? c.baseline.usage.totalTokens : 0;\n      var t2 = c.candidate && c.candidate.usage ? c.candidate.usage.totalTokens : 0;\n      if (t1 > maxTok) maxTok = t1;\n      if (t2 > maxTok) maxTok = t2;\n    });\n    host.innerHTML = data.cases.map(function (c) {\n      var t1 = c.baseline && c.baseline.usage ? c.baseline.usage.totalTokens : 0;\n      var t2 = c.candidate && c.candidate.usage ? c.candidate.usage.totalTokens : 0;\n      var w1 = Math.max(2, Math.round((t1 / maxTok) * 100));\n      var w2 = Math.max(2, Math.round((t2 / maxTok) * 100));\n      var bars = isRunOnly\n        ? '<div class=\"bar bar-head\" style=\"width:' + w2 + '%\"></div>'\n        : '<div class=\"bar bar-base\" style=\"width:' + w1 + '%\"></div><div class=\"bar bar-head\" style=\"width:' + w2 + '%\"></div>';\n      return '<div class=\"spark-row\"><span class=\"spark-id\">' + esc(c.id) + '</span><div class=\"spark-track\">' + bars + '</div><span class=\"spark-val\">' + (isRunOnly ? t2 : t1 + ' -> ' + t2) + ' tok</span></div>';\n    }).join('');\n  }\n\n  function renderCases() {\n    var host = document.getElementById('cases-list');\n    var filtered = data.cases.filter(matchesFilter);\n    if (!filtered.length) {\n      host.innerHTML = '<div class=\"empty\">No cases match the current filter.</div>';\n      return;\n    }\n    host.innerHTML = filtered.map(function (c) {\n      var cand = c.candidate || {};\n      var base = c.baseline || {};\n      var tokLabel = isRunOnly\n        ? ((cand.usage ? cand.usage.totalTokens : 0) + ' tok')\n        : ((base.usage ? base.usage.totalTokens : 0) + ' -> ' + (cand.usage ? cand.usage.totalTokens : 0) + ' tok (' + fmtDelta(c.deltas.totalTokens) + ')');\n      var bodyHtml = '';\n      if (isRunOnly || diffViewMode === 'inline') {\n        bodyHtml = '<div class=\"output-pane\"><div class=\"sub-label\">' + (isRunOnly ? 'Output' : 'Inline Word Diff') + '</div><pre class=\"diff-pre\">' + renderInlineDiff(c.outputDiff) + '</pre></div>';\n      } else {\n        bodyHtml = '<div class=\"side-grid\">' +\n          '<div class=\"output-pane\"><div class=\"sub-label\">Baseline Output</div><pre class=\"diff-pre\">' + esc(base.output || '') + '</pre></div>' +\n          '<div class=\"output-pane\"><div class=\"sub-label\">Candidate Output</div><pre class=\"diff-pre\">' + esc(cand.output || '') + '</pre></div>' +\n          '</div>';\n      }\n      return '<article class=\"case-card status-' + esc(c.status) + '\">' +\n        '<div class=\"case-head\"><div>' + badgeFor(c.status) + ' <strong>' + esc(c.id) + '</strong> <span class=\"muted\">' + esc(c.description) + '</span></div>' +\n        '<div class=\"case-meta\"><span>' + esc(tokLabel) + '</span><span>' + fmtUsd(cand.costUsd || 0) + '</span><span>' + (cand.latencyMs || 0) + 'ms</span><span>slop ' + (cand.slopScore || 0) + '</span></div></div>' +\n        bodyHtml +\n        renderTools(c.candidate || c.baseline) +\n        '<div class=\"assert-wrap\">' + renderAssertions(c.candidate || c.baseline) + '</div>' +\n        '</article>';\n    }).join('');\n  }\n\n  document.querySelectorAll('[data-filter]').forEach(function (btn) {\n    btn.addEventListener('click', function () {\n      activeFilter = btn.getAttribute('data-filter');\n      document.querySelectorAll('[data-filter]').forEach(function (b) { b.classList.remove('active'); });\n      btn.classList.add('active');\n      renderCases();\n    });\n  });\n\n  var searchEl = document.getElementById('search-input');\n  if (searchEl) {\n    searchEl.addEventListener('input', function () {\n      searchTerm = searchEl.value.trim().toLowerCase();\n      renderCases();\n    });\n  }\n\n  var toggleEl = document.getElementById('toggle-view');\n  if (toggleEl) {\n    toggleEl.addEventListener('click', function () {\n      diffViewMode = diffViewMode === 'side-by-side' ? 'inline' : 'side-by-side';\n      toggleEl.textContent = diffViewMode === 'side-by-side' ? 'Switch to Inline Diff' : 'Switch to Side-by-Side';\n      renderCases();\n    });\n  }\n\n  renderSparkbars();\n  renderCases();\n})();";

function renderHtmlShell(model) {
  const isRun = model.kind === "run";
  const s = model.summary;
  const candSum = model.candidateMeta?.summary || {};
  const title = isRun ? "llm-prompt-diff Run: " + model.suiteName : "llm-prompt-diff Report: " + model.suiteName;

  const subtitle = isRun
    ? "Model: " + (model.candidateMeta?.model || "n/a") + " | Cases: " + s.totalCases
    : "Baseline (" +
      (model.baselineMeta?.gitRef || model.baselineMeta?.model || "base") +
      ") vs Candidate (" +
      (model.candidateMeta?.gitRef || model.candidateMeta?.model || "head") +
      ")";

  const viewToggleBtn = isRun ? "" : '<button id="toggle-view" class="btn">Switch to Inline Diff</button>';
  const regBtn = isRun ? "" : '<button class="btn" data-filter="regressions">Regressions (' + s.regressions + ")</button>";
  const fixBtn = isRun ? "" : '<button class="btn" data-filter="fixes">Fixes (' + s.fixes + ")</button>";

  const passRateSub =
    (candSum.passed ?? 0) +
    "/" +
    (candSum.total ?? 0) +
    " passed" +
    (isRun ? "" : " (" + (s.passRateDelta >= 0 ? "+" : "") + s.passRateDelta + "%)");

  const tokenSub = isRun
    ? "in " + (candSum.totalInputTokens ?? 0) + " / out " + (candSum.totalOutputTokens ?? 0)
    : "Delta: " + (s.tokenDelta >= 0 ? "+" : "") + s.tokenDelta + " (" + s.tokenDeltaPct + "%)";

  const costSub = isRun
    ? "Single run: $" + Number(candSum.totalCostUsd ?? 0).toFixed(5)
    : "Delta: " + (s.costPer1kDeltaUsd >= 0 ? "+" : "") + "$" + Number(s.costPer1kDeltaUsd ?? 0).toFixed(4);

  const latencySub = isRun ? "Per case" : "Delta: " + (s.latencyDeltaMs >= 0 ? "+" : "") + s.latencyDeltaMs + "ms";
  const slopSub = isRun ? "0 = clean prose" : "Delta: " + (s.slopDelta >= 0 ? "+" : "") + s.slopDelta;

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    "<title>" + escapeHtml(title) + "</title>",
    "<style>",
    "  :root { --bg: #0f1117; --panel: #171a23; --border: #272c3a; --text: #e6e9f2; --muted: #8f98ad; --pass: #22c55e; --fail: #ef4444; --fix: #38bdf8; --warn: #f59e0b; --accent: #6366f1; }",
    "  * { box-sizing: border-box; }",
    "  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }",
    "  .wrap { max-width: 1200px; margin: 0 auto; padding: 24px 20px 48px; }",
    "  header { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; border-bottom: 1px solid var(--border); padding-bottom: 16px; margin-bottom: 20px; flex-wrap: wrap; }",
    "  h1 { margin: 0; font-size: 22px; letter-spacing: -0.02em; }",
    "  .sub { color: var(--muted); font-size: 13px; margin-top: 4px; }",
    "  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 12px; margin-bottom: 20px; }",
    "  .kpi { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }",
    "  .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }",
    "  .kpi-val { font-size: 22px; font-weight: 700; margin-top: 4px; }",
    "  .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 2px; }",
    "  .panel { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 18px; }",
    "  .panel-title { font-size: 13px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 10px; }",
    "  .spark-row { display: grid; grid-template-columns: 200px 1fr 120px; gap: 10px; align-items: center; margin-bottom: 8px; font-size: 12px; }",
    "  .spark-id { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, monospace; }",
    "  .spark-track { display: flex; flex-direction: column; gap: 3px; }",
    "  .bar { height: 7px; border-radius: 4px; }",
    "  .bar-base { background: #475569; }",
    "  .bar-head { background: var(--accent); }",
    "  .spark-val { text-align: right; color: var(--muted); font-family: ui-monospace, monospace; }",
    "  .toolbar { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 16px; }",
    "  .tabs { display: flex; gap: 6px; flex-wrap: wrap; }",
    "  .btn { background: var(--panel); color: var(--text); border: 1px solid var(--border); padding: 7px 12px; border-radius: 8px; cursor: pointer; font-size: 13px; }",
    "  .btn.active { background: var(--accent); border-color: var(--accent); color: #fff; }",
    "  .search { background: var(--panel); color: var(--text); border: 1px solid var(--border); padding: 7px 12px; border-radius: 8px; font-size: 13px; min-width: 220px; }",
    "  .case-card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 14px; }",
    "  .case-card.status-regression { border-left: 4px solid var(--fail); }",
    "  .case-card.status-fix { border-left: 4px solid var(--fix); }",
    "  .case-card.status-unchanged_pass { border-left: 4px solid var(--pass); }",
    "  .case-card.status-unchanged_fail { border-left: 4px solid var(--warn); }",
    "  .case-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }",
    "  .case-meta { display: flex; gap: 12px; font-size: 12px; color: var(--muted); font-family: ui-monospace, monospace; }",
    "  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; }",
    "  .badge-reg { background: rgba(239,68,68,0.18); color: #fca5a5; }",
    "  .badge-fix { background: rgba(56,189,248,0.18); color: #7dd3fc; }",
    "  .badge-pass { background: rgba(34,197,94,0.18); color: #86efac; }",
    "  .badge-fail { background: rgba(245,158,11,0.18); color: #fcd34d; }",
    "  .badge-add { background: rgba(99,102,241,0.2); color: #c7d2fe; }",
    "  .badge-rem { background: rgba(148,163,184,0.2); color: #cbd5e1; }",
    "  .side-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }",
    "  @media (max-width: 780px) { .side-grid { grid-template-columns: 1fr; } }",
    "  .output-pane { background: #0b0d13; border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }",
    "  .sub-label { font-size: 11px; text-transform: uppercase; color: var(--muted); margin-bottom: 6px; letter-spacing: 0.04em; }",
    "  .diff-pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, monospace; font-size: 12.5px; }",
    "  .diff-add { background: rgba(34,197,94,0.22); color: #bbf7d0; text-decoration: none; border-radius: 3px; }",
    "  .diff-del { background: rgba(239,68,68,0.22); color: #fecaca; text-decoration: line-through; border-radius: 3px; }",
    "  .tools-box { margin-top: 10px; background: #0b0d13; border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; font-size: 12px; }",
    "  .tools-box ul { margin: 4px 0 0 16px; padding: 0; }",
    "  .assert-wrap { margin-top: 12px; overflow-x: auto; }",
    "  .assert-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }",
    "  .assert-table th, .assert-table td { text-align: left; padding: 6px 8px; border-top: 1px solid var(--border); }",
    "  .assert-table th { color: var(--muted); font-weight: 600; border-top: none; }",
    "  .ok { color: var(--pass); font-weight: 700; }",
    "  .err { color: var(--fail); font-weight: 700; }",
    "  .muted { color: var(--muted); }",
    "  .empty { text-align: center; padding: 32px; color: var(--muted); background: var(--panel); border-radius: 10px; border: 1px dashed var(--border); }",
    "</style>",
    "</head>",
    "<body>",
    '<div class="wrap">',
    "  <header>",
    "    <div>",
    "      <h1>" + escapeHtml(title) + "</h1>",
    '      <div class="sub">' + escapeHtml(subtitle) + "</div>",
    "    </div>",
    '    <div class="sub">Generated ' + escapeHtml(model.comparedAt || "") + "</div>",
    "  </header>",
    '  <section class="kpi-grid">',
    '    <div class="kpi"><div class="kpi-label">Pass Rate</div><div class="kpi-val">' + (candSum.passRate ?? 0) + '%</div><div class="kpi-sub">' + escapeHtml(passRateSub) + "</div></div>",
    '    <div class="kpi"><div class="kpi-label">Regressions / Fixes</div><div class="kpi-val">' + s.regressions + " / " + s.fixes + '</div><div class="kpi-sub">' + (s.regressions > 0 ? "Action required" : "No regressions") + "</div></div>",
    '    <div class="kpi"><div class="kpi-label">Total Tokens</div><div class="kpi-val">' + (candSum.totalTokens ?? 0) + '</div><div class="kpi-sub">' + escapeHtml(tokenSub) + "</div></div>",
    '    <div class="kpi"><div class="kpi-label">Est. Cost / 1k Runs</div><div class="kpi-val">$' + Number(candSum.costPer1kRunsUsd ?? 0).toFixed(4) + '</div><div class="kpi-sub">' + escapeHtml(costSub) + "</div></div>",
    '    <div class="kpi"><div class="kpi-label">Avg Latency</div><div class="kpi-val">' + (candSum.avgLatencyMs ?? 0) + 'ms</div><div class="kpi-sub">' + escapeHtml(latencySub) + "</div></div>",
    '    <div class="kpi"><div class="kpi-label">Avg Slop Score</div><div class="kpi-val">' + (candSum.avgSlopScore ?? 0) + '</div><div class="kpi-sub">' + escapeHtml(slopSub) + "</div></div>",
    "  </section>",
    '  <section class="panel"><div class="panel-title">Token Usage Sparkbars</div><div id="sparkbars"></div></section>',
    '  <section class="toolbar">',
    '    <div class="tabs">',
    '      <button class="btn active" data-filter="all">All (' + s.totalCases + ")</button>",
    "      " + regBtn,
    "      " + fixBtn,
    '      <button class="btn" data-filter="failed">Failed (' + (s.regressions + s.unchangedFail) + ")</button>",
    '      <button class="btn" data-filter="passed">Passed (' + (s.fixes + s.unchangedPass) + ")</button>",
    "    </div>",
    '    <div style="display:flex;gap:8px;flex-wrap:wrap;">',
    "      " + viewToggleBtn,
    '      <input id="search-input" class="search" type="search" placeholder="Filter by case ID or output..." />',
    "    </div>",
    "  </section>",
    '  <main id="cases-list"></main>',
    "</div>",
    '<script id="report-data" type="application/json">' + safeJsonForScript(model) + "</script>",
    "<script>",
    CLIENT_SCRIPT,
    "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}

export function renderDiffHtml(diffReport) {
  return renderHtmlShell(normalizeToDiffModel(diffReport, "diff"));
}

export function renderRunHtml(runSnapshot) {
  return renderHtmlShell(normalizeToDiffModel(runSnapshot, "run"));
}
