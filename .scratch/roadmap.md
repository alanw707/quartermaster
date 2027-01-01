# Roadmap: Quartermaster as a daily driver

Decided 2026-12-09 after milestone three. This is the single plan for Quartermaster. See the [Windows evaluation](evaluation.md) for the 2026-12-12 measurements and remaining limitations. The release candidate still needs the developer's real-use checks.

## 0.6.0 · Specialist agents and Command center

[Implementation plan](agent-team/plan.md) · [Desktop design](agent-team/command-center.md) · [Matched results](agent-team/astra-command-center.md)

The lead coordinates specialist jobs, keeps their work in separate folders and brings decisions back to the conversation. The existing workspace remains the start screen. All 60 checks passed in both modes, but the team spent more tokens and time on these small tasks. The later worker follow-up and cleanup work remains in the 0.7.0 plan.

## The goal

Quartermaster is my daily-driver coding agent. I work in the **desktop app**; `qm` is the engine underneath, small and extensible in the way Pi is. What sets it apart stays the same: every request it sends is recorded, can be rebuilt and verified, and has a cost (ADR-0003). Everything can be inspected, and everything can be configured, down to the system prompt.

## The finish line

Two conditions, both needed:

1. The daily-driver checklist through Chief and workers (now milestone eleven) is done. Milestones twelve to sixteen are follow-ons. Optional experiments are not release gates.
2. I do a full week of real work in the app without falling back to another harness.

The milestones so far were each written from a problem (seeing what was sent and what it cost, reading it comfortably, running into the context limit). None said what a usable product needs, so "all tickets done" never meant "I can use it". This file is that definition.

## Milestones one to three (done)

| # | Milestone | Spec |
| --- | --- | --- |
| 1 | Command-line core: providers (Anthropic, Copilot, Codex), logins, four tools with permissions, the session record, per-turn cost | `.scratch/core-cli/spec.md` |
| 2 | The desktop app (Tauri over `qm serve`), the Inspector, the context usage report, repricing, suggestions | `.scratch/desktop-app/spec.md` |
| 3 | Handoffs and Session Chains | `.scratch/handoffs/spec.md` |

## Milestone four: Daily driver

Spec: `.scratch/daily-driver/spec.md`. Status: done (2026-12-10), merged into main by PR #3 (daa9558).

- **Context.** `AGENTS.md` (with `CLAUDE.md` as a fallback) loaded from the user folder, the project and its parents. The system prompt states the OS, shell, folder, date and git branch.
- **Tools.** `grep`, `find` and `ls` built in. They only read, so they never ask.
- **Everything configurable.**
  - Every text the model reads is a file that can be overridden per user or per project: the system prompt, `APPEND_SYSTEM.md`, the Handoff instruction and template, and each tool's description.
  - Settings are layered: defaults, then `~/.quartermaster/config.json`, then `.quartermaster/config.json`.
  - A Settings screen edits those same files and shows each value's source. Its Prompts tab shows the exact prompt a new session would get.
  - A session's prompt and settings are fixed when it starts and are in its record.
- **Everything inspectable.** Model requests stay recorded and verifiable. A network log adds every other provider call (logins, token refresh, model listings), with secrets masked.
- **App.**
  - Built on Preact with signals.
  - Three panes: sessions sidebar | conversation | a drawer with Cost, Context, Inspector and Handoff.
  - Markdown with highlighted code. Tool calls shown as cards, with diffs for edits, also in permission prompts.
- **Sessions.**
  - Tabs over live sessions, and status in the sidebar that updates itself.
  - A folder picker with recent folders.
  - Continuing an ended session by appending to its record. A session that ended in a Handoff goes on through its Handoff instead.
- **Permissions.**
  - "Always allow" rules per project.
  - A per-session yolo switch, shown and recorded.
  - Every folder is trusted: project files (`.quartermaster/`) always apply, and each session records which ones did.
- **Logins in the app.** A Providers screen for Copilot, Codex and Anthropic.
- **Composer.** Multi-line (Enter sends, Shift+Enter adds a new line), `@file` completion, ↑ history, slash commands.
- **Shell.** PowerShell by default; Git Bash by setting.

## Milestone five: Extensible

Spec: `.scratch/extensible/spec.md`; tickets in `.scratch/extensible/issues/`. Status: built and released as 0.2.0 (2026-12-10); tickets 1 to 11 are done. On 59f9609 the extracted app passed all three local provider simulations plus extension dialogs, skill invocation and retrieval, on-demand MCP discovery, permissions, steering and follow-up delivery. The local desktop also passed the 40% Handoff boundary, open-task transfer, memory lookup, retrospective approval and recall after restart. The isolated npm installation of 9169d4a repeated these checks through WebView2 with local providers. On e98e0a3 the global desktop passed the [real filesystem MCP check](evaluation.md) with a local model simulation, including cold and cached lookup, approval, denial and process shutdown. The installed 7056e37 desktop passed [nine local scenarios](evaluation.md#installed-desktop-provider-checks--7056e37) covering extensions, skills, filesystem MCP and Handoff with each provider fixture. Ticket 12 still needs the live Codex and Copilot walkthroughs. Decided in a grilling session; the paper trail is `.scratch/extensible/grilling.md`.

- **The central rule (ADR-0013):** an extension changes what the model sees only by appending to the record. Each request's messages rebuild from the recorded events, one by one.
- **Extensions:**
  - Loaded with no build step from `~/.quartermaster/extensions/` and `.quartermaster/extensions/`.
  - The API: `registerTool`, `registerCommand`, `on(...)` events, `sendMessage`, and dialogs (`confirm`, `select`, `input`, `notify`) shown by the app.
- **Skills** in the Agent Skills format, which are also slash commands (`/name args`, Pi's argument syntax). There are no separate prompt templates.
- **Tools behind a lookup (ADR-0014):** `tool_search` and `use_tool`. MCP servers start only when used.
- **Typing while the agent works:** Enter steers, delivered after the current batch of tool calls; Ctrl+Enter queues a follow-up.
- **Three built-in extensions:**
  - the task list: always plan first, replacing plan mode;
  - the retrospective, with Improvement Proposals;
  - the MCP bridge.
- **Memory (ADR-0015):** one file per memory, a derived SQLite FTS5 index, a memory index in the system prompt, automatic recall before each message, and `memory_search`/`memory_get`.
- **The smart zone:** Handoffs at 40% of the context window, with auto-continue on. The Handoff carries the working state, and memory the lasting facts (ADR-0002, amended).

## Since milestone five: releases 0.2.1 to 0.4.0

Not a milestone: fixes and features that came out of using the app. All released by 2026-12-11.

- **Reading a session.** Thinking is shown per turn. A finished turn folds to one line with its elapsed time and opens on demand. The task list marks tasks done correctly.
- **Model Switch (ADR-0018).** The composer switches provider, model, thinking level or context window between turns. The switch is recorded as `model_changed` and applies from the next request. This replaces "one model per session" (ADR-0008).
- **The same choice at the start.** The new-session form and the Handoff panel offer the picked model's thinking levels and context windows.
- **Cost across providers.** A session that switched provider lists each provider's part of the total instead of one figure.
- **Safer self-update.** Before the app quits to update, it asks the registry again that the version is `latest` and downloadable; if not, it stays open and says why.
- **Recover and delete (0.4.0, ADR-0019).** A session Quartermaster stopped without ending (a crash, a kill) is continued like an ended one; a tool call that was cut off is marked so. A session can be deleted, which moves its record to a trash folder.
- **Shell commands cannot hang a turn (0.4.0).** A command is stopped at its timeout, and one that leaves a process running no longer blocks. The running turn says what it waits on.
- **Update check on coming back (0.4.0).** The app checks for a new version when its window regains focus after an hour or more.

## Milestone six: Calm Exchange

[Spec and tickets](calm-exchange/spec.md)

**Status (2026-12-12): built on branch `milestone-six` (PR #23), all but the developer's 30-minute session.** Every slice of `.scratch/calm-exchange/spec.md` is in, plus clean streaming Markdown. The performance budget is met by test (`.scratch/calm-exchange/measurements.md`). Every view was critiqued (`.scratch/calm-exchange/critique/`), and every item rated high or under an hour is fixed; the rest are under Later. Left: the 30-minute session, read with `window.qmScrolls`.

Added 2026-12-11, from a grilling the same day. The goal: you read the model's message where it is, without chasing it. Work and its output stay a glance away, and the app stays fast in long sessions. Behind that, the larger aim stays: a harness that is aware of its context and efficient with it.

**The Exchange, settled:**
- **Only the Exchange scrolls.** The session header shrinks to one line and stays; the composer and the Task List sit in a fixed footer. The sidebar keeps its own scroll.
- **One movement per message.** When you send, your message moves to the top of the view once. The reply grows beneath it and the page does not move again, even past the bottom edge. A "Jump to latest" button appears while there is more below. Scrolling up to read back is never undone by new output.
- **Tool cards are one line.** Tool, what it worked on, status; a write or edit keeps its "+3 -1". A running command adds a small fixed-height box with its latest lines, gone when it ends. Every card starts closed, a failed one too, marked red with its status. Fixed heights mean nothing below a card shifts.
- **Ctrl+O** shows or hides every card's details in the session; a click still opens one card. Two states only: a Focus view (prompt, one summary line of the tool work, the answer) is the first thing to add if the 30-minute session still has you scrolling past tool work.
- **Exploration is grouped.** Consecutive reads, lists and searches fold into one row, "Explored: a.ts, b.ts, /pattern/", each call expandable inside it. A search that found nothing (exit code 1) is dimmed, not shown as a failure.
- **The footer shows the turn's cost as it runs.** The Working line adds a live token count for the turn beside its time, and a context % meter whose details open in the drawer. The core reports usage only when a turn ends, so it adds an unrecorded per-response event (spec, `.scratch/calm-exchange/spec.md`).
- **The Task List is not pinned.** Each `tasks` card says how far along the list is; the list stays in the Exchange where it was written.
- **Performance budget:** a session of 2,000 entries opens in under a second, scrolling stays smooth, and typing never lags while output streams. Collapsed cards render no contents and off-screen entries are skipped by the browser; list virtualisation only if that misses the budget. Measured by a test.

**What other harnesses do:**
- Claude Code, Codex CLI, opencode, pi, Aider, Cursor, Cline, Amp, Zed and Gemini CLI are researched from primary sources (`.scratch/calm-exchange/research-harnesses.md`).
- An idea is adopted only if it reduces the tokens sent to the model, or the time and attention needed to see what is happening, with a way to measure which. It must keep requests rebuilt from the record (ADR-0003). Being popular is not a reason.
- This milestone takes the interface ideas; the capability ideas became milestone seven, Lean context. The claims the research could not verify stay listed in its file and are not chased: each adopted idea is justified by our own measurement.

**Critique of every view:**
- The impeccable skill (installed by the developer) critiques every view: first the ones this milestone does not rebuild (sidebar, session list, Inspector, settings, providers, suggestions, prompts and dialogs) while the Exchange is rebuilt, then the new Exchange.
- Each critique gives a ranked list. Everything rated high is fixed here, and so is anything under an hour; the rest goes to Later, rank kept.

**Messages render cleanly, streaming too:** added 2026-12-11, from a screenshot of a running GPT-6.3 turn.
- **No raw Markdown while a reply streams.** A table's header row showed as `| Behaviour | Economy | … |` until the row under it arrived, because markdown-it only knows it is a table once the `|---|` line exists. The unfinished last block (a table, a list, an open code fence) is held back or drawn as plain prose until it can be parsed. A finished reply never shows a stray pipe or fence.
- **Fences inside fences.** A ```` ```text ```` written inside a code block showed as literal text, and the lines around it turned bold monospace. A fence of three backticks inside one of four (or a `~~~` fence) renders as the model meant it.
- **The pending steer chip sits in the composer's column**, the same width, not hanging off to its left. Its full text shows on hover.
- **A test per symptom.** Each is a rendering test that feeds the fake provider the screenshot's text, split into stream chunks, and checks the DOM after every chunk.
- More issues of this kind join this list as they turn up, rather than waiting for the impeccable critique.

**Done when:**
- In a real 30-minute session you scroll by hand only to read back.
- No streamed or finished reply shows raw Markdown syntax.
- The performance budget is met by test.
- Every high-rated critique item is closed.
- Each adopted research idea has its measurement recorded.

## Direction for milestones seven to sixteen

**Spend less per verified task, not just per request.** Before adding a model call, ask whether a local operation can do the work, what evidence the model needs now, and whether the result can be reused safely. A shorter prompt that causes retries, loses a constraint or breaks a valuable cache prefix can cost more.

Use this single plan for sequencing and acceptance. Existing ticket folders, commits and ADRs keep their original identifiers. The former 7B experiments belong to milestone ten. Earlier milestones ten through fourteen correspond to eleven through fifteen here. Follow the linked tickets by subject.

| Milestone | What the next session should start from | Deliverable |
| --- | --- | --- |
| 7 Lean context | Existing spec and issues, in order | Recorded, reversible choices about tool output |
| 8 Checkpoints and workspace isolation | Concurrent edits and crash recovery | Safe workspaces and selective undo |
| 9 Verification and evaluations | Replay plus isolated task fixtures | Cost and correctness baseline |
| 10 Intelligent Context Engine | Seven's rules and nine's comparisons | Fewer calls and smaller useful inputs, even with one pinned model |
| 11 Chief and workers | Isolation, verification and bounded context | Independently reviewable parallel work |
| 12 Semantic code intelligence | Targeted reads and dependency data | Versioned navigation and mechanical edits |
| 13 Model routing and budgets | Per-provider cost and quality evidence | Optional automatic selection and spending controls |
| 14 Project memory and workflows | Existing Memory, Skills and verification | Reusable, checked procedures |
| 15 Browser integration | Isolated runs and evidence capture | Verifiable UI outcomes |
| 16 A fluid desktop experience | Whole-app critique, streaming traces and bug reproduction | Consistent visuals, responsive interaction and verified workflows |

### Contracts that apply across milestones

- **Model choice and efficiency are separate.** Manual pins provider and model until the developer changes them. It gets every compatible local optimization, including batching, retrieval, cache management, loop detection and budgets. No implicit switches, paid helpers, reviewer model or fallback. A failed or unavailable model stops with a choice. Test with Manual first so switching to a cheaper model cannot disguise a regression.
- **Context policy is independent:** Full (baseline within provider and tool limits), Balanced (conservative filtering) and Maximum savings (more aggressive tested rules). No profile can bypass permissions, skip verification or drop user constraints. External ranking is a separate, explicit opt-in, off by default even in Auto. Show effective settings and any overrides.
- **Protect the task:** keep the current objective, user amendments, permissions, acceptance criteria, unresolved failures, decisions still in force and evidence needed for the next step. Preserve provider-required call/result structure. When uncertain, retain the evidence or ask; never pretend unavailable content is present.
- **Keep the record authoritative.** Record everything that affects a request before sending it, including selected text, rule versions and decisions. Rebuild the actual bytes from the append-only record without a live provider, mutable workspace or SQLite index (ADRs 0003, 0013). Extra artifacts may be needed for alternate replay or retrieval; report missing artifacts explicitly. Respect session deletion, project boundaries and retention (ADR-0019).
- **Respect the existing architecture.** Dedicated tools and per-operation permissions stay (ADR-0016). Resident definitions are stable for a session; use lookup for optional tools (ADRs 0006, 0014). Handoffs remain the default instead of rewriting conversation history (ADR-0002). Windows first.

### Performance engineering in five phases

Measure how long the developer waits and what the harness consumes locally, alongside cost per verified success. These phases follow the existing milestones. They do not add tickets to seven or assume any speedup.

**Phase 1 — Capture a baseline (seven and eight).** At seven's handoff, retain reproducible fixtures for short and long histories, ordinary output and oversized logs. In eight, add checkpoint, restore and concurrent workspace cases. Compare the previous revision with the candidate on the same machine. If timings are unavailable, hand the fixture to nine and mark the baseline missing; do not infer runtime from replay token estimates.

- Time submission to request dispatch, tool completion to next dispatch, dispatch to first visible model text, and submission to verified completion. Mark tool-only responses separately. Split out approval waits, queueing, tool execution and verification. Do not sum overlapping spans or attribute network time to local processing.
- Measure context assembly, hashing, output storage, previews, masking and retrieval separately. Record CPU time, peak and post-task process memory, disk reads/writes and retained artifact size. Identify included child processes and instrumentation overhead. Check cancellation to actual stop, including outstanding work.

**Phase 2 — Set regression budgets (nine).** Run the fixtures locally with fixed responses to isolate harness overhead, then run matched live tasks with the same pinned model to measure user-visible latency. Vary history size, repository size and concurrency separately. Record revision, hardware, runtime, trial count and cache state; distinguish cold and warm local runs from provider cache hits. Report median and spread, with p95 and p99 only when sample sizes support them. Keep timeouts, cancellations and failed attempts visible.

**Exit:** publish a reproducible baseline by workload. Use baseline variability and responsiveness needs to set latency, CPU, memory and storage limits before candidate trials. Name the metric, comparison, tolerance and pass rule. Missing or inconclusive evidence is not a pass.

**Phase 3 — Test the context engine (ten).** Compare Full with one rule enabled at a time, then the combined profile. Measure whether adding one result rescans unchanged history. Test incremental updates, lazy reads and bounded caches against a fresh rebuild, including edits, permission changes and restarts. Keep optional work off the request path where possible; count background work through cleanup. Test cancellation and a slow or unavailable ranker without bypassing permissions or losing required evidence.

**Exit:** enable a rule by default only if it meets nine's budgets and quality checks and shows a measured benefit after re-reads, retries and cache rebuilds. Keep the previous policy available. A faster local step alone does not establish a faster task.

**Phase 4 — Test scale and contention (eleven and twelve).** Compare one agent with concurrent workers on equivalent work. Measure queue delay, combined CPU and peak memory, disk contention, cancellation and cleanup. For code navigation, compare plain search with cold indexing, warm queries and incremental updates after external edits. Include the first task's indexing cost, not just warm queries.

**Exit:** document tested concurrency and repository sizes, where limits are exceeded, and when to queue work or use plain search. Verify foreground responsiveness and fresh results while indexing or workers run.

**Phase 5 — Check end-to-end overhead (thirteen to sixteen).** In thirteen, separate routing time, queueing and cold-cache switches from model response time; compare with Manual. In fourteen, measure memory lookup, invalidation and storage growth against avoided rediscovery. In fifteen, separate browser startup, capture, encoding, transfer and verification; include browser processes and retained evidence. In sixteen, replay identical streams to distinguish gaps in incoming data from delays in rendering, typing and stopping a response.

**Exit:** rerun the relevant baseline at each milestone. Report regressions and the decision to ship, revise or keep a feature off. During the week of real use, turn repeatable stalls, resource growth and slow cancellation into fixtures. Version any budget changes with their rationale; do not move a limit to pass a trial.

### Evidence and open questions

The audited local snapshot (request cutoff `2026-12-12T01:42:45.451Z`) contained 303 reconstructed requests; 279 reported usage. Of 10,454,404 input tokens, 9,494,656 were cache reads. One session contributed about 90% of input. Shell results accounted for an estimated 52% of input overall but only 7% outside that session. These are character-weighted estimates, **not dollar shares or a representative benchmark**. Repetition does not establish what can safely be dropped. Recheck price coverage before claiming savings; do not mix snapshots.

Measure long and short sessions separately. Investigate large user-message parts (including provider wrappers and Handoffs), repeated diagnostics, generated edit arguments, cache misses and unnecessary serial calls. Attribute by call ID and wire format where possible; label ambiguous matches. Prefer improving shell evidence and avoiding whole requests to merging tool definitions.

## Milestone seven: Lean context

[Spec and tickets](lean-context/spec.md)

The eight Lean context tickets are integrated. Follow the existing spec for the order of the preview and masking rules.

The [existing tickets](lean-context/issues/) cover storage, preview selection and historical masking. See also the [harness comparison](calm-exchange/research-harnesses.md). Neither preview nor masking runs a tool again.

1. **Output Store and preview interface.** Preserve original text and status, associate the result with its call and content hash, and let new preview rules work without changing the shell runner or provider adapters.
2. **Replay before optimization.** Save baseline fixtures. Compare rule-on/off token estimates separately from byte-for-byte verification of the actual request. Older records may lack full results; mark those comparisons unavailable.
3. **Oversized results.** Show a bounded preview and an explicit retrieval reference; retain useful failure evidence and make truncation visible. The developer can still inspect full output.
4. **Shell slices.** Support head/tail selection without clipping the developer's live view. Test empty, noisy and failed commands.
5. **Background jobs.** Distinguish the wait threshold from cancellation. Before slice 05 lands, settle the hard runtime limit and explicit timeout semantics in its spec: a hard stop must not silently become background execution. Bound concurrent jobs, poll only new output, and verify cancellation and session shutdown clean up child processes.
6. **Large reads.** Outline large files when no range is requested; support targeted reads and a useful fallback when no symbols are found.
7. **Historical masking.** Record the decision before sending. Test the spec's recent-window and threshold defaults against repeated prefix invalidation and long turns with unresolved evidence. Confirm the planned masking ADR before changing what is sent. No generated summaries.
8. **Inspector.** Show the first observed prefix change separately from suspected expiry or eviction. A drop in cached tokens alone does not establish the cause.

**Done when:** the eight slices pass their existing checks, recorded requests rebuild byte for byte offline, rule comparisons disclose unavailable inputs, and a new preview rule needs no tool or provider change. Replay estimates payload differences, not live savings. No Jev, new SQLite dependency, automatic routing or model-generated compaction in this milestone.

## Milestone eight: Checkpoints and workspace isolation

[Spec and tickets](checkpoints/spec.md)

**Implemented through ticket 09.** Restore previews, stale-file guards, HEAD notices, conflict checks, worktrees, crash reconciliation and collection are in place. Codex changed files by edit and shell while HEAD moved. That trial exposed an LF restoration bug on Windows. After the fix, desktop replay preserved both files byte for byte and retained the developer commit. F5 and Ctrl+R keep three open sessions and drafts. A second test exposed an existing ignored file that Restore could delete after an ignore rule changed. New shell checkpoints in 9223807 protect newly visible paths and skip uncertain originals. Review older sessions manually. All three local provider simulations passed a restart and exact restore. Ticket 10 still needs the other real providers. A developer can now open a conflict in an editor and opt into restoring matching hunks. Interrupted Git shell calls have a separate review on continuation. Later developer edits may be present, so these differences are excluded from Restore.

Before two agents can write at once, I need to know whose changes I am looking at and be able to undo one agent's work without losing anyone else's.

- Show the branch, worktree and active sessions for each project. Offer a separate Git worktree and branch for each writing session. Flag changes to HEAD or files since the agent read them.
- Checkpoint the starting state, including uncommitted work, and each turn's changes independently of commits. Show a diff by file and hunk before restoring a file or a turn. Keep checkpoints available after a crash.
- Never silently overwrite a later edit. When ownership is ambiguous, show the conflict and leave the file alone until the developer decides.

**Done when:** two sessions edit the same project while the developer makes an overlapping change. After a restart, restoring one session preserves the other session's work and the developer's edits, or stops at a visible conflict. Test both paths.

## Milestone nine: Verification and evaluations

[Spec and tickets](verification/spec.md)

**Implemented and exercised.** The project now runs typechecking and a focused tool budget check. A recorded baseline of at least two minutes prompts once before repeating it. Checks run with normal permissions and distinguish new, existing and stale failures. The two-model comparison covered four cross-file tasks with tools enabled and disabled. All 16 verified. The offline audit rebuilt all 1,725 requests from the 116 approved sessions. See the [evaluation](evaluation.md) for run IDs, verdicts and the latest regression results.

A model saying it is done and the harness verifying its work are two different things.

- Let a project name its checks (typecheck, tests, build) and acceptance criteria. Run commands under the existing permission rules. Show the command, result and evidence in the app and session record.
- Compare with the starting state. Distinguish new and pre-existing failures, skipped or missing checks, timeouts and results made stale by later edits. Only mark the change verified when all required checks pass on the current state.
- Build a repeatable evaluation suite from coding tasks at fixed revisions, each in a clean workspace. Record model, settings, harness version and trial count. Compare completion rate, regressions, false completion claims, human interventions, elapsed time, tokens and cost per successful task. Keep notional and billed costs separate.

**Done when:** a fixture with an existing failure, a regression and an edit after a passing check reports each correctly. A baseline and a candidate can run the same suite and produce a comparison linked to the underlying records.

### Measurement contract for nine and later

- Extend the existing per-request Inspector and aggregate across the task, including retries, failed attempts, re-reads, Handoffs, workers and optional helper services. Separate request bytes, provider-reported input, cache reads/writes, generated output, request count and elapsed time. Label local estimates, unknown usage and failed requests without usage. Do not add cached tokens twice.
- Audit missing prices against provider, model ID, effective date, pricing tiers and billing unit. Keep original recorded prices separate from explicit repricing. Show coverage by requests and tokens. Distinguish billed usage, included allowances, credits, notional subscription equivalents and unknowns. Unknown is not free. Do not claim actual bill savings from repriced or incomplete runs.
- **Cost per verified success** = total comparable cost of all attempts / number of verified successes. Report zero successes explicitly. Show pass rate, regressions, retries, human interventions, time to completion, additional retrievals and lost-evidence incidents alongside it. Keep currencies and billing bases separate.
- Start with short edits, noisy failures, long debugging, repository exploration, repeated reads, a user correction many turns back, an external file change, and a Handoff. Include both cold and warm cache cases. Fix repo revision, task, provider, model, reasoning settings, permissions, checks and limits. Repeat live trials; report sample size, spread and outliers. Never upload historical sessions as benchmark inputs without consent.
- Compare other harnesses only under equivalent conditions. Publish reproducible fixtures and aggregate results, not private records. Lower cost with lower verification quality is not a win. Set the pass-rate tolerance, latency budget and minimum meaningful savings before trials; reject permission or evidence failures outright.

**Handoff to ten:** supply a baseline report, [performance budgets by workload](#performance-engineering-in-five-phases), price coverage, failure examples and a way to compare one rule at a time. Do not make an unproven percentage target a release condition.

## Milestone ten: Intelligent Context Engine

[Spec and tickets](token-efficiency/spec.md)

The [96-trial report](token-efficiency/report.md) covers eight configurations on GPT-5.6 Luna at a pinned revision. Short tool descriptions were the only candidate to meet the rule. The default is unchanged. Full, balanced and maximum profiles are available and the Inspector flags repeated reads. Automatic reuse, batching and external ranking are experiments without a demonstrated whole-task benefit.

**Question:** can a developer pin one model and still spend materially less per verified task? Start with the Output Store, replay and Inspector from seven. Use nine's live suite to decide what ships. No new provider is required.

### First: remove work, then reduce the evidence sent

1. **Profiler.** Rank calls by first-send size, repeat count, cumulative input, estimated uncached share and extra round trips. Show actual usage separately from estimated attribution. Identify when a cheap optimization merely displaced cost into more generated tokens or retries.
2. **Evidence instead of logs.** Parse known test, build, Git and diagnostic output locally. Preserve exit status, counts, failure locations, distinct errors and relevant stack frames. Collapse repetition, not distinct failures. Unknown formats get a bounded original excerpt and explicit range/search retrieval. Never infer success from a parser alone.
3. **Version-aware reuse.** Track result hash, source version, workspace, permissions and what the model can still see. Send an unchanged marker or diff only if its base remains available in context. On a changed file, lost base or Handoff, fetch current evidence. Never reuse side effects or assume an unchanged command means unchanged environment.
4. **Avoid model round trips.** Batch independent reads, searches and diagnostic queries with bounded concurrency. Combine intermediate results locally and return the supporting evidence once. Preserve dependencies, per-operation permissions, cancellation and errors. Detect repeated actions without progress; offer the previous result or ask for a new approach. Polling a changing job is not a loop.
5. **Reduce generated output.** Compare concise arguments, targeted edits and local formatting with whole-file rewrites. Keep exact-match edits and reviewable diffs. Evaluate a restricted typed batch of known operations before considering general Code Mode. No unrestricted generated scripts or new universal shell tool.

### Then: select context under a budget

- Assemble protected content first, then fresh evidence, relevant history and optional memory. Reserve room for the response and provider overhead. Prefer stable prefixes. Do not continuously reorder history. Compare the cost of keeping cached tokens with rebuilding the prefix, re-fetching evidence and additional calls. If protected content cannot fit, offer a Handoff or ask the user to narrow scope.
- Start with deterministic references and local retrieval over authorised artifacts. Test a rebuildable SQLite full-text index only if it improves retrieval over simpler search. Separate historical snapshots from current files. Memory contains durable decisions with sources, not raw command logs.
- Show the developer what was included, shortened, masked or retrieved, why, and how to inspect the source. Record actual selections, including any external ranking decision, so replay never asks a ranker again. Avoid claiming counterfactual savings as observed cost.

### Experiments, not required dependencies

| Comparison | What must be proved |
| --- | --- |
| Full baseline vs seven's rules vs local parsers | Lower whole-task cost without hiding unexpected failures |
| Serial vs bounded batches and loop detection | Fewer inference calls without racing edits or suppressing legitimate retries |
| Fixed masking vs cache-aware batches | Net savings after cache rebuilds, extra retrievals and Handoffs |
| Local search vs optional local ranker vs Jev | Better evidence recall or cost than the best local baseline, including helper latency and charges |
| Handoff vs experimental older-message summary | Constraints and provenance survive; count generation and lost cache. Experimental opt-in via `history.summarise` under ADR-0028. Off by default. Handoff remains the default. |

For Jev, evaluate structured relevance decisions, not prose generation. Shortlist locally, send only explicitly approved candidate content, never whole histories by default. Check data handling, retention, provider terms and pricing first. Key reusable decisions by task, candidate version, policy and ranker version. On uncertainty, retain evidence; on outage, fall back to local selection. No ranker decides permissions. See [TypeSafe's passage example](https://docs.typesafe.ai/cookbooks/classifying_rag_passages).

**Done when:** a pinned-model comparison reports whole-task cost, quality, latency and recovery from missing context. Ship only validated rules with individual off switches. Verify no unauthorized provider calls, no stale reads, no lost user corrections and identical request reconstruction. A negative result for an optional experiment is a valid outcome.

**Research leads, not Quartermaster results:** [observation masking vs summarization](https://arxiv.org/abs/2508.21433), [programmatic tool use](https://www.anthropic.com/engineering/advanced-tool-use), [repository maps](https://aider.chat/docs/repomap.html), [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching/) and [server-side conversation state](https://developers.openai.com/api/docs/guides/conversation-state/). Fewer bytes on the wire need not mean fewer billed tokens.

## Milestone eleven: Chief and workers

[Spec and tickets](chief-workers/spec.md)

**Implemented and checked live (ticket 09, 2026-12-18).** A gpt-6.3-astra chief delegated two CLI options for this repository to gpt-6.2-sol and gpt-6-luna workers. Both changes were accepted without conflict and verified together. The [matched single session](evaluation.md#live-chief-and-workers-on-this-repository--6c548bc) finished sooner (215 s against 302 s) with fewer requests (21 against 29), but cost more ($0.43 against $0.18 notional). One pair proves neither difference. Open frictions: worker worktrees need a setup step before their baseline check, and `qm replay` reports unreproduced whole `read` results. Earlier: two Luna workers on a translation fixture, and a Windows line-ending false conflict fixed with a regression test. Actual overlaps still stop. A running chief checks accepted work automatically. For an ended chief, use **Continue and verify**.

**Local comparison, 12 December.** All four paired replays on the packaged CLI produced identical, verified files. A single session used three requests and verified in a median 1,365 ms. A chief with two workers used six requests and took 5,210 ms before branch cleanup. Use one session for small, coupled patches. These were scripted responses. [Worker review measurements](evaluation.md#worker-review--33546cd) also cover missing jobs, overlapping confirmations, stale changes and a 24-file diff whose median collection time fell from 1,394 to 276 ms.

- The Chief delegates separable work only when likely to save time or cost. Reuse Handoff briefs: objective, constraints, relevant symbols and artifact references, acceptance checks, owned files, allowed tools and hard limits. Do not clone the entire parent history.
- Each Worker has its own record, Inspector, cancellation and cost. Use isolated worktrees for writes. Share only authorised evidence with a known version. Manual workers inherit the pinned model unless explicitly configured otherwise. A different model is never assumed available.
- Bound total parallelism, time, tokens and spend across the Session Tree. Surface individual and combined usage. Workers return diffs, verification evidence and unresolved issues. The Chief flags conflicts, asks before integration and re-verifies the combined change.

**Done when:** two workers complete independent changes, a third is cancelled cleanly, an overlapping edit is detected and the developer can inspect total cost and combined checks. Compare with one agent; delegation is optional, not the default for small fixes.

## Milestone twelve: Semantic code intelligence

[Spec and tickets](code-intelligence/spec.md)

**Implemented and compared.** All four tasks passed for both models with and without code tools. Requests fell from 114 to 102 across the two models, but total elapsed time increased. Tool availability alone does not prove which operations saved calls. Keep text search available. On 59f9609, immediate external saves invalidate old TypeScript positions and stale rename approvals. All ten local edits in the [navigation comparison](evaluation.md) produced the expected caller. The median warm lookup with 512 callers fell from 223.5 to 30.1 ms. Checking a small result set on this repository took an extra 12.5 ms. WebView2 verified a three-file rename, a restart and exact restore.

Start with TypeScript. Maintain a local incremental map of symbols, imports, references, callers and related tests. Rank the smallest useful subgraph for the task rather than injecting a whole repository map. Use language services for diagnostics, targeted reads, safe renames and mechanical transformations. Version symbol handles, reject stale edits, preview diffs and fall back to text search when unsupported.

**Done when:** a cross-file rename passes project checks, external edits invalidate stale handles and the same tasks are compared with plain search for cost, calls and correctness. Add other languages based on observed demand.

## Milestone thirteen: Model routing and budgets

[Spec and tickets](routing-budgets/spec.md)

**Implemented.** Manual model selection, roles, pinning, opt-in fallbacks, worker allowlists, per-delegation limits and session, tree, day and month budgets. Optional hard limits reserve token or price ceilings before each attempt. A local lock coordinates calendar budgets across processes. Auto is opt-in for ordinary messages in an unpinned main session and uses comparable local evaluations. [Offline results](evaluation.md) cover selection and cache estimates. Usage shows how many replies and tokens have a price for individual sessions, worker trees and Handoffs. Failed attempts with missing usage have unknown cost. Live end-to-end timing, actual plan costs and the sustained-use check remain open.

- **Manual:** pin the selected provider/model, including across continuation and Handoffs unless explicitly changed. Apply all local efficiency features. A rate limit offers wait, retry, stop or an explicit switch, never an automatic paid substitution.
- **Auto:** opt in to an allowlist and Economy, Balanced or Maximum Quality objective. Choose the least costly capable option using task evidence, actual plan pricing, context capacity, cache continuity and observed reliability. Prefer staying on the current model when switching costs outweigh benefits. Require explicit fallback permission. Consider making Auto the default only after measured success and user consent.
- **Custom:** map roles such as exploration, coding and review to approved models and define escalation limits. Model policy does not imply consent to external context services. Honour ADR-0018: only switch between turns, log the choice and reason before use, preserve tool definitions and recheck the selected provider's context limit.
- Show expected and actual spend separately. Reserve budget across concurrent workers and helpers. Offer per-task, daily and monthly limits and approval thresholds. If price or maximum exposure is unknown, pause before a hard monetary limit could be breached; provide token/request limits for non-metered plans. Never silently skip required checks to meet a budget.

**Done when:** tests cover Manual with every context profile, denied fallback, an unavailable provider, a cold-cache switch, missing prices and concurrent workers approaching one shared limit. A developer can see why each model was chosen and override the next turn.

## Milestone fourteen: Project memory and reusable workflows

[Spec and tickets](memory-workflows/spec.md)

**Implemented.** Provenance, retirement, flags for stale and conflicting memories, stages, approval gates and transfer across Handoffs. Explicit reads and selected recall results recheck the underlying files. In the [local benchmark](evaluation.md), a current recipe reduced three file reads to one memory lookup. Stale and unapproved recipes still needed three reads and added about 6.6 kB. The effect on live rediscovery is unmeasured.

Extend file-backed Memory (ADR-0015) with provenance, approval, last verification and invalidation. Separate task state from durable project decisions. Verified Recipes capture successful procedures, prerequisites, checks and relevant file versions. Revalidate when the environment changes. A workflow links stages and approval gates; neither a recipe nor a Skill grants permission to run commands.

**Done when:** a feature workflow resumes after a Handoff with pending approval intact, a changed build script invalidates an old recipe and the developer can trace, correct or remove stale knowledge. Measure avoided rediscovery calls.

## Milestone fifteen: Browser integration and visual verification

[Spec and tickets](browser-verification/spec.md)

**Implemented through ticket 04.** Local Edge fixtures catch a broken button and a shifted layout and pass after repair. The Checks tab shows attached screenshots and console evidence. Tests cover blocked navigation, redirects, sensitive fields and keyboard retrieval. The [local measurements](evaluation.md) include image capture, transfer, comparison, browser processes and retained bytes. On 8e47ab1, overlapping cancellation and cleanup callers wait for the same shutdown. Reopening a pending image shares its request. Two of 18 visual checks spent about 15 seconds closing Edge. The Checks panel identifies slow cleanup. On 806a6a3, diagnostic streams still open after process exit are released after a short drain period. Six packaged checks cleaned up in 247–449 ms.

Use an isolated browser against approved local apps. Attach screenshots, interaction evidence and console errors to acceptance criteria. Prefer the changed region or relevant diagnostic over repeatedly sending entire screens. Keep sensitive data out of shared reports and require approval before external image processing.

**Done when:** a repeatable UI scenario catches a broken interaction and layout regression, records evidence and passes after the fixes. Compare image, text and retrieval costs.

## Milestone sixteen: A fluid desktop experience

**In validation.** See the [review by surface](evaluation.md) for measured behavior, decisions and open gaps. The installed Windows build is 7056e37. Held Enter no longer approves a write when Allow takes focus. The [Windows evaluation](evaluation.md) records the desktop reproduction, 29 focused tests, permission descriptions in WebView2 and the preceding browser cleanup checks. The [installed app](evaluation.md#native-desktop-performance--7056e37) passed all seven performance cases on five WebView2 launches. Opening 2,000 entries took 277–336 ms. Typing during readback reached the second frame within 15 ms and Stop feedback took 4–9 ms. The earlier build 8e47ab1 passed 1,644 distinct tests.

On 6b4cb9f, the keyboard walkthrough covered changes to model selection and interruption. Escape and Tab work while the model list loads, thinking changes retain focus, and Escape in the message box stops a reply without losing the draft. The keyboard walkthrough passed on the extracted and installed builds. All 1,642 distinct tests passed, including five rounds of the seven performance cases. Simulated taps passed 18 layouts. The [Windows evaluation](evaluation.md) distinguishes local results from the remaining real-use checks.

On e98e0a3, growing replies preserve selected text and the horizontal position inside code through highlighting and folding. All seven long-session checks passed five times on the extracted candidate. A 2,000-entry conversation opened in 513–675 ms, the worst scroll frame was 7 ms and Stop feedback took 6–10 ms during the combined typing and reading test. See [the paired desktop measurements](evaluation.md) for the earlier miss, native timings and limitations. On 82fb6fc the active session stays visible beside Details. Titled tabs, a switcher and keyboard navigation distinguish conversations using one model. Returning to the source of a Handoff no longer redirects. Automatic continuation can carry an unsent draft into an empty composer. A manual start keeps the draft in the original tab. The 136 functional UI checks, packaged desktop workflows and 13 Windows UI Automation views passed. On 82fb6fc all six performance cases passed five times each. The 2,000-entry session opened in 380–539 ms with a median of 451 ms. The slowest scroll frame took 7 ms and the longest keypress-to-paint delay was 14 ms at 100 updates per second. On 59f9609 all 30 isolated performance checks passed. The 2,000-entry session opened in 428–669 ms with a median of 463 ms. The slowest scroll frame took 14 ms. The longest keypress-to-paint delay was 13 ms at 100 streaming updates per second. The archived cost, request links and tool totals fit the seven tested window sizes from 360 to 1,920 pixels. Send waits for model changes and submission acknowledgements. Typed-ahead text stays separate from the submitted message. A multi-file rename shows paths and line numbers in a keyboard-scrollable review. The earlier build missed budgets under load. Smooth streaming keeps GPU acceleration and reduced median worst first-reply key delay from 122 to 8 ms in three native pairs. One frame gap reached 66 ms. General settings are searchable and all eight sections fit the six tested widths. Cross-device results are still needed. Windows UI Automation checked 13 states including keyboard focus during Restore. The seven drawer tabs and narrow worker cost rows were checked. A screen reader, physical touch and the developer's real-use walkthrough remain open.

Critique the entire app, not just the Exchange. Keep what works. Use Claude Desktop and Codex as references for perceived responsiveness, visual rhythm and streaming, not as evidence of how they render. Carry forward six's reading position and long-session budget, nine's performance baselines and fifteen's visual checks. Record the reported uneven streaming as a symptom; establish its cause before choosing a fix.

### 1. Walk every journey and inspect every element

Inventory every view, shared component, overlay and interaction, including features added since six. Walk first launch and provider setup, finding and resuming work, composing and steering, approving or denying tools, interrupting, reviewing changes, recovering from errors, inspecting usage, handing off and changing settings. Include empty, busy, offline, disabled, error and recovery states as applicable.

For each element, record its purpose, what draws attention, how the next action is discovered, and what happens with mouse, keyboard and touch. Capture friction with a screenshot or short interaction trace. Mark **keep, simplify, remove or redesign**, with a reason and a check for the result. Prioritize lost work, unclear permissions, reading interruptions and frequent actions before cosmetic changes.

### 2. Establish a consistent visual language

- Prefer familiar icons, small graphics and purposeful motion over repeated labels. For example, show a square Stop button while a response runs, with an accessible name, a tooltip on hover or focus and immediate feedback while stopping. Keep the target stable; a second click must not accidentally send a draft. Retain visible words for unfamiliar actions, permission scope, destructive choices and recovery instructions. Test recognition without coaching.
- Define shared spacing, alignment, control sizes, type sizes, weights, line heights and readable line lengths. Review dense tool rows beside prose, code, diffs and tables. Check narrow and wide windows, zoom and Windows display scaling for clipping, crowding and excessive gaps.
- Apply semantic colors and typography consistently across light, dark and system themes, including menus, dialogs, syntax highlighting, selections, focus rings, disabled controls and status indicators. Switch themes mid-stream without losing focus or position. Check contrast and Windows high contrast; never rely on color alone.
- Use motion to explain a change of state, not to delay an action. Review hover, focus, pressed, loading, expansion, cancellation and completion together. Respect reduced motion, preserve keyboard navigation and avoid announcing every streamed fragment to screen readers.

### 3. Diagnose and smooth response streaming

Replay identical timestamped streams locally, including tiny deltas, bursts, pauses, split Markdown, long code blocks, tables, tool events and interruption. Compare with live sessions. Trace arrival, parsing, highlighting, rendering, layout and paint separately to distinguish provider pauses from local stalls. Measure first visible text, gaps between visible updates while data is available, input delay, missed frames and time from final event to settled display.

Compare the baseline with grouping pending updates per display frame, updating only the changing message tail and deferring expensive highlighting. Do not hide pauses behind artificial typing delays. Preserve selection, scroll position, Jump to latest, prompt cancellation and exact final content. Exercise typing and scrolling during a long reply in a 2,000-entry session.

Profile before trying GPU acceleration. If painting or compositing is the bottleneck, compare compositor-friendly transitions with the baseline on supported Windows hardware and with acceleration unavailable. Check frame timing, CPU, GPU and memory use, text clarity and fallback behavior. Keep acceleration only for a demonstrated benefit; it is not a remedy for delayed network events or expensive parsing.

### 4. Hunt UI and functional bugs before and after redesign

Run the same journeys on the baseline and candidate. For each action, check both what the interface shows and what actually happened in the session record, workspace or saved settings. Use isolated fixtures. Distinguish existing defects, new regressions and design preferences.

- **Visual and interaction:** look for clipped text, obscured controls, overlapping layers, stale indicators, broken shortcuts, focus traps, missed clicks, scroll jumps and controls that look enabled but do nothing.
- **Functional:** interrupt during streaming or tool execution, double-submit, switch sessions with an unsent draft, deny a permission, disconnect and reconnect, retry a failure, restart and resume. Verify no duplicate operations, lost drafts, cross-session updates, unauthorized edits, false completion or inconsistent history. Check settings persist and visible usage agrees with recorded usage where available.
- Record steps, expected and observed results, frequency, environment, severity and redacted evidence. Reproduce fixes against the original case. Add interaction or state regression tests for repeatable functional failures and visual checks for layout defects; screenshots alone cannot verify behavior.

**Done when:** every inventory item has a disposition and every changed journey has before/after evidence. Resolve blocking issues, retest fixes and document remaining defects and trade-offs. Repeat the walkthrough with keyboard alone, screen reader, reduced motion, theme changes and display scaling. Agree on responsiveness limits from the baseline before comparing candidates. Show smoother delivery on the reproduced problem without delaying first text, losing content, moving the reader or regressing input and Stop responsiveness. If the cause is upstream, document the trace and remaining limitation rather than claiming a rendering fix.

## Milestone seventeen: Native context savings and evidence retrieval

**Astra Maximum validated on three coding tasks.** [Nine matched pairs](../docs/native-evidence.md#astra-read-before-write-validation-december-17-2026) reduced input and estimated cost with all repairs verified. Enable evidence previews for new primary Codex GPT-6.3 Astra Maximum coding sessions with the compact tool interface and no explicit summariser list. Keep result search opt-in and continue broader workload validation.

### Delivery order

1. **17A — Search and recovery.** Rank lines across the session's stored outputs with SQLite FTS5 and BM25. Batch related searches in one bounded response. Deduplicate hits, cite the output hash and line, and retain exact regex and ranged reads. Build the index only on demand. Mark partial searches and honor cancellation.
2. **17B — Process before sending.** Apply local deterministic transformations to structured JSON, shell and test output. Use adaptive budgets. Keep small results intact, preserve diagnostics and explicit ranges, and include a recoverable source for every shortened result. Keep worker findings, changed lines, checks, open questions and blockers.
3. **17C — Handoff continuity.** Keep the fresh model session and single desktop conversation. Allow explicit retrieval from the directly linked predecessor in the same workspace. Never replay the old transcript or expand search to unrelated projects, workers or Trash.
4. **17D — Net input accounting.** Show gross savings and retrieval costs separately in Usage and Inspector. Count repeated inputs, tool definitions, queries and returned text. Measure extra turns, cache effects and provider costs separately in matched trials. Report missing evidence and negative savings.
5. **17E — Optional interoperation.** Validate Context Mode through the existing MCP interface as an optional comparison. Keep native operation independent of external services, runtimes and third-party source code.

### Acceptance gates

- Replay real long sessions read-only against current Maximum, including the 509-request workload. Label prefixes separately from complete records. Never count overlapping requests twice. Record missing originals, failed calls, source-line accuracy, batch latency and incremental input tokens. Publish only aggregates.
- Run matched tasks with and without the changes before promotion. Require no loss of verified task completions, diagnostic evidence, worker decisions or recovery accuracy. Include JSON precision, permission boundaries, cancelled searches, malformed outputs and stale handoffs. Offline replay alone cannot establish answer quality.
- Measure cold and warm retrieval, p50 and p95 turn latency, peak memory, desktop responsiveness and net input after extra calls. Keep any feature with a regression opt-in. Recheck the largest sessions on Windows.
- Stretch goals are 45–55% overall input savings, 60–75% tool-result savings and 25–35% median session savings relative to full resend. These are targets, not measured results. Report incremental savings against the shipping strategy separately.

## After every major milestone: The week

Use the desktop app for a full week of real work. Record each time I need another harness, intervene manually or undo an agent mistake. Turn repeatable failures into regression tests or evaluation tasks. Fix blockers and repeat until a week passes without falling back to another harness.

## Kept as they are

- The tool set is fixed when a session starts (ADR-0006). A Model Switch changes the model, not the tools.
- A Handoff starts a fresh model session (ADR-0002). Optional history summaries reduce input inside a session (ADR-0028). Memory complements the Handoff.
- Windows only.

## Later

Images in messages, macOS and Linux, code signing, the auto-updater for installer (setup exe) installs, the session-record search in the SQLite index, embeddings and graph links for memory, Code Mode for tools (the model writes a script against typed tool APIs; ADR-0016). (Self-update for npm installs ships with milestone five's release, 0.2.0.)

## How it is built

The same workflow as milestones two and three:
1. A spec, then thin tickets.
2. Each ticket in its own session and worktree, merged into the milestone branch.
3. A manual check against real providers as the last ticket.

**New:** after each merged ticket the app is rebuilt and reinstalled, so I can use it as it grows.
