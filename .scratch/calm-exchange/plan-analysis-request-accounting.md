# Analysis: request accounting and context savings

## What the reader sees

- Requests list: provider-reported input (including cache read/write), output tokens, and estimated context saved when a reliable baseline exists. Keep cache diagnostics. Keep token usage separate from monetary cost.
- Request detail: provider-reported token totals; cost calculated from the recorded historical rate when available, labeled calculated rather than invoiced. Under the totals, list the parts with one **Est. input tokens** column and cache status. Remove the default **≈ local** and **Share** columns. Providers generally do not report an exact count or cost per part.
- Show the strategies that affected the request, their scope, and estimated savings where supported. Distinguish preview, output masking/reuse, and history summarization from provider cache reuse. Do not show savings as a reduction in output or the bill. Use Not available for missing usage, price, or baseline; reserve zero for known zero.

## PR 1 — Request accounting and strategies

1. Keep reconstruction and verified raw export as the source of truth (`src/requests.ts`, `src/inspect.ts`, `src/rebuild-check.ts`). Use the request’s own usage, not the entire turn’s totals; preserve retries and unknowns. Calculate cost using the matching recorded historical price where attribution is safe (`src/cost.ts`). Never use a current price as a silent substitute.
2. Expose strategy decisions already recorded before this request (`src/runner.ts`, `src/context/preview.ts`). A recorded decision’s savings estimate is not automatically the savings on every later request. For a request comparison, reconstruct the same request with the supported transformations undone and use one local estimator on both versions. Avoid overlap/double counting; never subtract adjacent requests or use cache reads as context savings. If only an isolated strategy is measurable, label its scope and omit combined savings. `src/context/replay.ts` provides offline precedent; do not call the model.
3. Keep the list lightweight: use an indexed pass over recorded metadata for summaries, and do heavier reconstruction only for the opened request. Defer a list-level number if it cannot be produced cheaply and reliably. No added provider calls, background replay, or default rendering of request bodies. Benchmark against `scripts/bench-inspector.ts`.
4. Verify through the Inspector endpoint and browser: retries, missing usage/price, cache read/write, overlapping strategies, non-reconstructible context, and preserved verified raw export (`test/serve-inspector.test.ts`, `test/replay.test.ts`, `test/ui.test.ts`).

## PR 2 — Explain what is inside the system prompt

1. Retain the original wire prompt and its exact order; record optional, versioned source spans from the existing template render (`src/prompts.ts`, `prompts/SYSTEM.md`, `src/runner.ts`). Account for custom templates, appended text, multiple or inline placeholders, and empty values. Do not infer categories by parsing generated Markdown headings.
2. Expand the System prompt into distinct **Base instructions**, **Project instructions (AGENTS.md and other loaded files)**, and **Skills catalogue** subparts. Name the actual loaded files. The catalogue is what was sent (skill names/descriptions/paths); a skill body loaded later remains where it actually appeared (`src/skills.ts`). Omit empty sections. These are subparts of one wire part, not extra messages or extra totals.
3. Only show source spans that match the verified request exactly. For legacy or mismatched records, keep the intact System prompt and whatever verified provenance is available; do not reread current disk files. No prompt, hash, cache prefix, or usage changes.
4. Verify span reassembly, legacy fallback, unchanged request bytes/hash and cache totals across Anthropic, Chat Completions, and Responses (`test/prompts.test.ts`, `test/serve-inspector-wires.test.ts`, `test/serve-context.test.ts`), then exercise the labels in the browser.

Both slices are independent of Workers drawer #48 and Activity spacing #51. Two read-only reviewers traced the accounting and rendering paths independently. Review implementations separately for Standards and Spec on pinned diffs.
