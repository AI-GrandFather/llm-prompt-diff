/**
 * Deterministic assertion engine for LLM and AI-agent evals.
 * Zero external dependencies, zero paid LLM-as-a-judge calls required.
 */

export const DEFAULT_SLOP_PHRASES = Object.freeze([
  "delve into",
  "delving into",
  "in today's fast-paced world",
  "in today's digital landscape",
  "game-changer",
  "game changer",
  "i hope this email finds you well",
  "i hope this message finds you well",
  "it's important to note",
  "it is worth noting",
  "tapestry of",
  "rich tapestry",
  "testament to",
  "unlock the power",
  "revolutionize the way",
  "seamlessly integrate",
  "leverage the power",
  "navigate the complexities",
  "embark on a journey",
  "let's dive in",
  "without further ado",
  "at the end of the day",
  "cutting-edge",
  "robust and scalable",
  "holistic approach",
  "foster a sense of",
  "paramount importance",
  "ever-evolving landscape",
  "beacon of",
  "pivotal role",
  "underscore the importance",
  "paradigm shift",
  "realm of",
  "meticulously crafted",
  "elevate your",
  "transformative impact",
  "synergize",
  "thought leader",
]);

function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === "object") {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function isSubsetMatch(actual, expected) {
  if (expected === null || typeof expected !== "object") {
    return deepEqual(actual, expected);
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length < expected.length) return false;
    return expected.every((item, i) => isSubsetMatch(actual[i], item));
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
  for (const [k, v] of Object.entries(expected)) {
    if (!Object.prototype.hasOwnProperty.call(actual, k)) return false;
    if (!isSubsetMatch(actual[k], v)) return false;
  }
  return true;
}

function getJsonType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/**
 * Recursive JSON Schema subset validator.
 * Supports: type, required, properties, additionalProperties, items, enum, const,
 * minimum, maximum, exclusiveMinimum, exclusiveMaximum, minLength, maxLength,
 * pattern, minItems, maxItems, uniqueItems, anyOf, oneOf, allOf.
 */
export function validateJsonSchema(value, schema, path = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") {
    return { valid: true, errors };
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actualType = getJsonType(value);
    const matches = allowed.some((t) => {
      if (t === "number") return actualType === "number" || actualType === "integer";
      return t === actualType;
    });
    if (!matches) {
      errors.push(`${path}: expected type ${allowed.join("|")}, got ${actualType}`);
      return { valid: false, errors };
    }
  }

  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
  }

  if (Array.isArray(schema.enum)) {
    if (!schema.enum.some((item) => deepEqual(value, item))) {
      errors.push(`${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
    }
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      errors.push(`${path}: ${value} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      errors.push(`${path}: ${value} >= exclusiveMaximum ${schema.exclusiveMaximum}`);
    }
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: length ${value.length} < minLength ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push(`${path}: length ${value.length} > maxLength ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined) {
      const re = new RegExp(schema.pattern);
      if (!re.test(value)) {
        errors.push(`${path}: string does not match pattern /${schema.pattern}/`);
      }
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push(`${path}: array length ${value.length} > maxItems ${schema.maxItems}`);
    }
    if (schema.uniqueItems) {
      for (let i = 0; i < value.length; i++) {
        for (let j = i + 1; j < value.length; j++) {
          if (deepEqual(value[i], value[j])) {
            errors.push(`${path}: duplicate array items at indices ${i} and ${j}`);
            break;
          }
        }
      }
    }
    if (schema.items && typeof schema.items === "object") {
      for (let i = 0; i < value.length; i++) {
        const res = validateJsonSchema(value[i], schema.items, `${path}[${i}]`);
        errors.push(...res.errors);
      }
    }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, reqKey)) {
          errors.push(`${path}: missing required property "${reqKey}"`);
        }
      }
    }
    if (schema.properties && typeof schema.properties === "object") {
      for (const [propKey, propSchema] of Object.entries(schema.properties)) {
        if (Object.prototype.hasOwnProperty.call(value, propKey)) {
          const res = validateJsonSchema(value[propKey], propSchema, `${path}.${propKey}`);
          errors.push(...res.errors);
        }
      }
    }
    if (schema.additionalProperties === false && schema.properties) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) {
          errors.push(`${path}: unexpected additional property "${key}"`);
        }
      }
    } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      const defined = schema.properties || {};
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(defined, key)) {
          const res = validateJsonSchema(value[key], schema.additionalProperties, `${path}.${key}`);
          errors.push(...res.errors);
        }
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      const res = validateJsonSchema(value, sub, path);
      errors.push(...res.errors);
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const anyPassed = schema.anyOf.some((sub) => validateJsonSchema(value, sub, path).valid);
    if (!anyPassed) errors.push(`${path}: value matched none of anyOf schemas`);
  }
  if (Array.isArray(schema.oneOf)) {
    const count = schema.oneOf.filter((sub) => validateJsonSchema(value, sub, path).valid).length;
    if (count !== 1) errors.push(`${path}: value matched ${count} of oneOf schemas (expected 1)`);
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Extract JSON text either directly or from a fenced markdown block.
 */
export function parseJsonOutput(text, { extractMarkdown = true } = {}) {
  const raw = String(text ?? "").trim();
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (err) {
    if (extractMarkdown) {
      const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
      if (match) {
        try {
          return { ok: true, value: JSON.parse(match[1].trim()) };
        } catch (innerErr) {
          return { ok: false, error: innerErr.message };
        }
      }
    }
    return { ok: false, error: err.message };
  }
}

/**
 * Built-in AI-slop detector with customizable wordlist.
 */
export function detectSlop(text, { extraPhrases = [], ignorePhrases = [] } = {}) {
  const lower = String(text ?? "").toLowerCase();
  const ignoreSet = new Set(ignorePhrases.map((p) => p.toLowerCase()));
  const phrases = [...DEFAULT_SLOP_PHRASES, ...extraPhrases]
    .map((p) => p.toLowerCase())
    .filter((p) => p && !ignoreSet.has(p));

  const uniquePhrases = [...new Set(phrases)];
  const matches = [];
  let totalMatches = 0;

  for (const phrase of uniquePhrases) {
    let idx = lower.indexOf(phrase);
    let count = 0;
    let firstIndex = -1;
    while (idx !== -1) {
      if (firstIndex === -1) firstIndex = idx;
      count += 1;
      idx = lower.indexOf(phrase, idx + phrase.length);
    }
    if (count > 0) {
      totalMatches += count;
      matches.push({ phrase, count, index: firstIndex });
    }
  }

  const wordCount = Math.max(1, lower.split(/\s+/).filter(Boolean).length);
  // Slop score normalized to 0..100 (capped)
  const score = Math.min(100, Math.round((totalMatches / Math.max(1, wordCount / 40)) * 25));

  return { matches, totalMatches, score };
}

/**
 * Token Jaccard + n-gram cosine similarity against a reference string (no embeddings API needed).
 */
export function computeSimilarity(actual, reference) {
  const normA = normalizeWords(actual);
  const normB = normalizeWords(reference);

  if (normA.length === 0 && normB.length === 0) {
    return { score: 1, jaccard: 1, cosine: 1 };
  }
  if (normA.length === 0 || normB.length === 0) {
    return { score: 0, jaccard: 0, cosine: 0 };
  }

  // Token Jaccard
  const setA = new Set(normA);
  const setB = new Set(normB);
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  const jaccard = union === 0 ? 0 : intersection / union;

  // Word unigram + bigram + char trigram TF cosine similarity
  const vecA = buildNgramVector(normA);
  const vecB = buildNgramVector(normB);
  const cosine = cosineSimilarity(vecA, vecB);

  const score = Math.round((0.45 * jaccard + 0.55 * cosine) * 10000) / 10000;
  return {
    score,
    jaccard: Math.round(jaccard * 10000) / 10000,
    cosine: Math.round(cosine * 10000) / 10000,
  };
}

function normalizeWords(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function buildNgramVector(words) {
  const map = new Map();
  const bump = (key, weight = 1) => map.set(key, (map.get(key) || 0) + weight);

  for (let i = 0; i < words.length; i++) {
    bump(`w:${words[i]}`, 1);
    if (i + 1 < words.length) {
      bump(`b:${words[i]}_${words[i + 1]}`, 1.25);
    }
  }
  const joined = words.join(" ");
  for (let i = 0; i <= joined.length - 3; i++) {
    bump(`c:${joined.slice(i, i + 3)}`, 0.35);
  }
  return map;
}

function cosineSimilarity(mapA, mapB) {
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const [k, v] of mapA.entries()) {
    magA += v * v;
    const other = mapB.get(k);
    if (other !== undefined) dot += v * other;
  }
  for (const v of mapB.values()) {
    magB += v * v;
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function matchSingleToolCall(actual, expectedSpec) {
  const spec = typeof expectedSpec === "string" ? { name: expectedSpec } : expectedSpec;
  if (actual.name !== spec.name) {
    return { ok: false, reason: `expected tool "${spec.name}", got "${actual.name}"` };
  }
  const actualArgs = actual.args ?? {};
  if (spec.args !== undefined && !deepEqual(actualArgs, spec.args)) {
    return {
      ok: false,
      reason: `tool "${spec.name}" args mismatch: expected ${JSON.stringify(spec.args)}, got ${JSON.stringify(actualArgs)}`,
    };
  }
  if (spec.argsContains !== undefined && !isSubsetMatch(actualArgs, spec.argsContains)) {
    return {
      ok: false,
      reason: `tool "${spec.name}" args missing expected subset ${JSON.stringify(spec.argsContains)} (got ${JSON.stringify(actualArgs)})`,
    };
  }
  if (spec.argsSchema !== undefined) {
    const schemaRes = validateJsonSchema(actualArgs, spec.argsSchema, `${spec.name}.args`);
    if (!schemaRes.valid) {
      return { ok: false, reason: schemaRes.errors.join("; ") };
    }
  }
  return { ok: true };
}

/**
 * Evaluate agent tool-call sequence and argument constraints.
 */
export function evaluateToolCalls(actualToolCalls = [], spec = {}) {
  const calls = Array.isArray(actualToolCalls) ? actualToolCalls : [];
  const mode = spec.mode || "subset";
  const ordered = spec.ordered !== false;
  const expected = Array.isArray(spec.expected) ? spec.expected : [];
  const forbidden = Array.isArray(spec.forbidden) ? spec.forbidden : [];

  // Check forbidden tools first
  for (const call of calls) {
    if (forbidden.includes(call.name)) {
      return {
        passed: false,
        message: `Forbidden tool "${call.name}" was called`,
      };
    }
  }

  if (mode === "none") {
    if (calls.length > 0) {
      return {
        passed: false,
        message: `Expected no tool calls, got [${calls.map((c) => c.name).join(", ")}]`,
      };
    }
    return { passed: true, message: "No tool calls invoked as expected" };
  }

  if (mode === "exact") {
    if (calls.length !== expected.length) {
      return {
        passed: false,
        message: `Expected exactly ${expected.length} tool call(s), got ${calls.length} ([${calls.map((c) => c.name).join(", ")}])`,
      };
    }
    for (let i = 0; i < expected.length; i++) {
      const m = matchSingleToolCall(calls[i], expected[i]);
      if (!m.ok) {
        return { passed: false, message: `At call #${i + 1}: ${m.reason}` };
      }
    }
    return { passed: true, message: `Exact tool sequence matched (${expected.length} calls)` };
  }

  // Subset mode
  if (ordered) {
    let cursor = 0;
    for (let i = 0; i < expected.length; i++) {
      const exp = expected[i];
      let found = false;
      let lastReason = "";
      while (cursor < calls.length) {
        const m = matchSingleToolCall(calls[cursor], exp);
        cursor += 1;
        if (m.ok) {
          found = true;
          break;
        }
        lastReason = m.reason;
      }
      if (!found) {
        const name = typeof exp === "string" ? exp : exp.name;
        return {
          passed: false,
          message: `Expected tool "${name}" not matched in order${lastReason ? ` (${lastReason})` : ""}`,
        };
      }
    }
    return { passed: true, message: `Matched ${expected.length} expected tool call(s) in order` };
  }

  // Unordered subset
  const used = new Set();
  for (const exp of expected) {
    let matchedIdx = -1;
    for (let i = 0; i < calls.length; i++) {
      if (used.has(i)) continue;
      if (matchSingleToolCall(calls[i], exp).ok) {
        matchedIdx = i;
        break;
      }
    }
    if (matchedIdx === -1) {
      const name = typeof exp === "string" ? exp : exp.name;
      return { passed: false, message: `Expected tool "${name}" not found in calls` };
    }
    used.add(matchedIdx);
  }
  return { passed: true, message: `Matched ${expected.length} expected tool call(s)` };
}

/**
 * Evaluate a single assertion against an eval case execution context.
 */
export function evaluateAssertion(assertion, context) {
  const output = String(context.output ?? "");
  const type = assertion.type;

  switch (type) {
    case "contains": {
      const cs = assertion.caseSensitive === true;
      const hay = cs ? output : output.toLowerCase();
      const needle = cs ? String(assertion.value) : String(assertion.value).toLowerCase();
      const passed = hay.includes(needle);
      return {
        type,
        passed,
        message: passed ? `Contains "${assertion.value}"` : `Expected output to contain "${assertion.value}"`,
      };
    }

    case "not_contains": {
      const cs = assertion.caseSensitive === true;
      const hay = cs ? output : output.toLowerCase();
      const needle = cs ? String(assertion.value) : String(assertion.value).toLowerCase();
      const passed = !hay.includes(needle);
      return {
        type,
        passed,
        message: passed ? `Does not contain "${assertion.value}"` : `Output unexpectedly contained "${assertion.value}"`,
      };
    }

    case "regex": {
      const re = new RegExp(assertion.pattern, assertion.flags || "");
      const matched = re.test(output);
      const passed = assertion.negate ? !matched : matched;
      return {
        type,
        passed,
        message: passed
          ? `Regex /${assertion.pattern}/${assertion.flags || ""} ${assertion.negate ? "did not match" : "matched"}`
          : `Regex /${assertion.pattern}/${assertion.flags || ""} ${assertion.negate ? "unexpectedly matched" : "failed to match"}`,
      };
    }

    case "json_valid": {
      const parsed = parseJsonOutput(output, { extractMarkdown: assertion.extractMarkdown !== false });
      return {
        type,
        passed: parsed.ok,
        message: parsed.ok ? "Valid JSON output" : `Invalid JSON: ${parsed.error}`,
      };
    }

    case "json_schema": {
      const parsed = parseJsonOutput(output, { extractMarkdown: assertion.extractMarkdown !== false });
      if (!parsed.ok) {
        return { type, passed: false, message: `Invalid JSON before schema check: ${parsed.error}` };
      }
      const res = validateJsonSchema(parsed.value, assertion.schema);
      return {
        type,
        passed: res.valid,
        message: res.valid ? "JSON matches schema" : `Schema violation: ${res.errors.join("; ")}`,
      };
    }

    case "max_tokens": {
      const field = assertion.field || "output";
      const usage = context.usage || {};
      const actual =
        field === "input" ? usage.inputTokens ?? 0 : field === "total" ? usage.totalTokens ?? 0 : usage.outputTokens ?? 0;
      const passed = actual <= assertion.value;
      return {
        type,
        passed,
        message: passed
          ? `${field} tokens (${actual}) <= ${assertion.value}`
          : `${field} tokens (${actual}) exceeded limit ${assertion.value}`,
      };
    }

    case "max_latency_ms": {
      const actual = context.latencyMs ?? 0;
      const passed = actual <= assertion.value;
      return {
        type,
        passed,
        message: passed
          ? `Latency ${actual}ms <= ${assertion.value}ms`
          : `Latency ${actual}ms exceeded limit ${assertion.value}ms`,
      };
    }

    case "max_cost_usd": {
      const actual = context.costUsd ?? 0;
      const passed = actual <= assertion.value;
      return {
        type,
        passed,
        message: passed
          ? `Cost $${actual.toFixed(6)} <= $${assertion.value}`
          : `Cost $${actual.toFixed(6)} exceeded limit $${assertion.value}`,
      };
    }

    case "tool_calls": {
      const res = evaluateToolCalls(context.toolCalls, assertion);
      return { type, passed: res.passed, message: res.message };
    }

    case "no_slop": {
      const slop = detectSlop(output, {
        extraPhrases: assertion.extraPhrases,
        ignorePhrases: assertion.ignorePhrases,
      });
      const maxMatches = assertion.maxMatches ?? 0;
      const passed = slop.totalMatches <= maxMatches;
      return {
        type,
        passed,
        message: passed
          ? `No AI slop detected (${slop.totalMatches} matches, score ${slop.score})`
          : `AI slop detected (${slop.totalMatches} > ${maxMatches}): ${slop.matches.map((m) => `"${m.phrase}"`).join(", ")}`,
        details: slop,
      };
    }

    case "similarity": {
      const sim = computeSimilarity(output, assertion.reference);
      const minScore = assertion.minScore ?? 0.5;
      const passed = sim.score >= minScore;
      return {
        type,
        passed,
        message: passed
          ? `Similarity ${sim.score.toFixed(3)} >= ${minScore} (jaccard=${sim.jaccard.toFixed(2)}, cosine=${sim.cosine.toFixed(2)})`
          : `Similarity ${sim.score.toFixed(3)} < ${minScore} (jaccard=${sim.jaccard.toFixed(2)}, cosine=${sim.cosine.toFixed(2)})`,
        details: sim,
      };
    }

    default:
      return {
        type: String(type),
        passed: false,
        message: `Unknown assertion type: "${type}"`,
      };
  }
}

/**
 * Evaluate all assertions for a case and compute baseline slop score.
 */
export function evaluateAll(assertions = [], context = {}) {
  const results = assertions.map((a) => evaluateAssertion(a, context));
  const passCount = results.filter((r) => r.passed).length;
  const failCount = results.length - passCount;
  const slop = detectSlop(context.output ?? "");

  return {
    passed: failCount === 0,
    passCount,
    failCount,
    results,
    slopScore: slop.score,
    slopMatches: slop.matches,
  };
}
