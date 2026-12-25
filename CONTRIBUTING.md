# Contributing to llm-prompt-diff

Thanks for wanting to improve `llm-prompt-diff`.

## Design Rules

1. **Zero external runtime dependencies.** Keep `package.json` free of `dependencies`. Use Node.js 20+ built-ins (`node:crypto`, `node:fs`, `node:child_process`, global `fetch`).
2. **Deterministic first.** Assertions and cassette replay must work offline at $0 without calling paid LLM-as-a-judge APIs.
3. **Prove every change.** Add or update tests in `test/run.mjs` and verify `npm test` passes on Node 20+.

## Local Workflow

```bash
git clone https://github.com/AI-GrandFather/llm-prompt-diff.git
cd llm-prompt-diff
npm test
npm run demo
```

## Pull Requests

- Keep diffs focused on one feature or fix.
- Update `README.md` when adding CLI flags, assertion types, or provider adapters.
- Avoid adding build steps or transpilers; keep plain ESM `.mjs` modules.
