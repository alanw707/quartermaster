# Main Chat UX — source review and proposed slices

Scope: conversation, session header, Activity, and composer. Exclude Workers drawer internals, Analysis, sidebar, and settings. Two research passes were delegated: (1) message/tool/job projection and public model narrative, (2) transcript and composer usability. Both delegated review passes returned. Current `origin/main` checked at `0fb22fd` (#51). The new layout and reading-continuity findings are source-based and need browser reproduction.

## Activity placement

`ui/views/live.tsx` renders `SessionHead`, `RunBar`, and the scrollable `Log`; `TeamStrip` is currently in the footer before verification and the composer. In wide layouts the `.team-strip` container query in `ui/style.css` positions the card in the gutter. PR #51 fixes inline spacing but does not move Activity.

Prototype one compact, named Activity summary at the top of the chat, below the session header and above the scrollable Exchange, wherever Activity is in flow. On wide screens compare an upper gutter placement against the header summary; show just one entry point. Example: “Activity · 2 running · Typecheck and tests; Standards review”. Use recorded task purposes, not job IDs; if there is no purpose, use an honest generic fallback. Expand on demand to see details. Preserve permission, budget, and workflow decisions as explicit actions. Disappear when idle, without an empty spacer or unexpectedly moving focus or a reader’s scroll position.

In the Exchange, investigate grouping repeated polling under the originating activity, with raw logs still available. Keep public model updates, meaningful decisions, user requests, results, errors, and required approvals distinguishable. Do not treat raw model thinking as a substitute for a progress summary. Prefer existing events and public model messages; do not add model calls just to make the interface look busy.

Acceptance: narrow chat, drawer open, wide chat, keyboard disclosure, active-to-idle transition while reading back, no duplicate Activity entry point, and no change to actions or requests sent to the model.

## Findings: transcript and job polls

- Native `shell` can leave a process running and return a job ID (`src/tools/shell.ts:175–209`). Native `job` can then poll, wait, or stop it and return new output (`src/tools/job.ts:186–233`). The Exchange projects result text and errors but not structured job status (`src/runner.ts:1599–1609`, `src/exchange.ts:253–295`). That leaves the generic card showing JSON arguments and a line count (`ui/components/tool-card.tsx:125–166,217–243`). The external `functions.job` host mapping is not verified in this repo.
- Link native polls to the originating command and recorded purpose. Fold only repeated polls with no new output or status change, preserving raw details. Surface new output, terminal status, truncation, errors, and approvals. Use existing events; no change to execution or model inputs.
- Public model text and provider thinking are separate streams (`src/runner.ts:1493–1508`, `ui/state/sessions.ts:490–509`). Completed turns fold intermediate prose together with tools and thinking beneath “Worked” (`ui/components/turns.tsx:110–148`), so the visible transcript alone cannot show whether the model narrated too little. Keep consequential public updates and decisions visible; reduce raw thinking to optional detail by default. Do not invent a rationale from tool activity or add model calls for narration.

## Findings: reading and decisions

- `ui/components/turns.tsx:107–148` folds work when the turn completes. Browser acceptance: an expanded card the reader is using stays visible and focused while untouched work may still fold. Keep meaningful public updates outside the fold.
- Chat currently restores `scrollTop`, not a stable transcript location (`ui/views/live.tsx`, `ui/state/sessions.ts`). Browser acceptance: a reader who switches tabs while output arrives returns to the same passage and disclosure state, including after reflow; a reader following latest still returns to latest. Reproduce before changing anchoring.
- #50 already merged and covers permission/budget pointer and keyboard parity plus passive permission arrival; do not refile those. Follow-up hypotheses: workflow rejection needs an explicit description of what happens next, and the draft/actions may be squeezed when queue, completions and decisions share a short window. Verify at 640×480 and 200% zoom; keep focus and required actions accessible. Keep these separate from the initial Activity/layout slice.
