# Milestone two: the desktop app, the inspector and the reports

Status: done (2026-12-09; tickets 01–12 done, including the manual check against real Copilot in ticket 11)

Labels: ready-for-agent

## Problem Statement

Milestone one gave me `qm`, which records every request a session sends and prints what each turn cost. But the record is a JSONL file and the figures are lines on stderr. To learn where a session's tokens went I still have to reprint requests one at a time and read raw JSON. I cannot see at a glance which part of a request is large, what changed since the last one, where the provider's cache stopped helping, or how the context window filled up over a session. I cannot ask what the same session would have cost on another model. And I can run only one session per terminal, with no view I would want to keep open all day.

## Solution

A desktop app for Windows: a Tauri window over the same `qm` core, which it starts as `qm serve` (ADR-0009). In the app I can start and run several sessions at once, answer permission prompts, interrupt turns and watch cost as each turn ends, exactly as the command line does. Every past session opens in the same app, where I can:

- open the **Inspector** on any request: its parts with their sizes, what changed since the request before it, where the cached prefix ended, and the raw bytes as sent, verified against their hash;
- read the session's **Context Usage Report**: how the context window was filled, by category, at each turn and as it grew, with the largest parts listed;
- **Reprice** the session through another model's price table;
- read **Suggestions** drawn by fixed rules from my session records, each with the figures behind it.

Everything shown is derived from the session record, which stays the source of truth (ADR-0003). The core refuses anyone but the app that started it (ADR-0010).

## User Stories

### The core as a server

1. As a developer, I want the app to start the `qm` core itself, so that I never run a server by hand.
2. As a developer, I want the core to listen only on 127.0.0.1, so that nothing on my network can reach it.
3. As a developer, I want every request to the core to carry a token made fresh at each launch, so that a web page in my browser cannot drive my shell through it.
4. As a developer, I want requests with a foreign `Host` or `Origin` refused, so that DNS rebinding cannot reach the core.
5. As a developer, I want the token never written to a session record or a log, so that it cannot leak like a credential.
6. As a developer, I want closing the app to stop the core, so that no server outlives the window.
7. As a developer, I want the core in the app to be the same `qm.exe` as the command line, so that a session behaves the same wherever I run it.

### Running sessions in the app

8. As a developer, I want to start a session from the app by choosing a provider, a model, a project folder and a permission level, so that I do not need a terminal.
9. As a developer, I want the model list in that form to come from the provider, with each model's context limit, so that I choose knowing the real limit.
10. As a developer, I want to be told in the app when I am not logged in to the chosen provider, with the command that logs me in, so that I know what to do.
11. As a developer, I want to type a message and see the reply stream in, so that the app feels as live as the command line.
12. As a developer, I want each tool call shown as it happens with its arguments, so that I can follow what the agent does.
13. As a developer, I want permission prompts shown in the app with allow and deny buttons, so that nothing changes on disk without my say.
14. As a developer, I want a denied call reported to the model as denied, as on the command line, so that it can try another way.
15. As a developer, I want an interrupt button that stops the running turn, so that I can stop a mistake early.
16. As a developer, I want an interrupted turn recorded as interrupted, as on the command line, so that the record stays truthful.
17. As a developer, I want each turn's tokens, cost, session total and context share shown when the turn ends, so that I see cost as I go.
18. As a developer, I want the turn-cost and context warnings shown in the app, so that expensive turns do not pass unnoticed.
19. As a developer, I want provider errors and retries shown in the app in the same words as the command line, so that I know whether to retry.
20. As a developer, I want to run several sessions at once, each in its own folder or the same one, so that I can work on more than one thing.
21. As a developer, I want each running session's record to hold only its own requests, so that sessions running together never mix in the record.
22. As a developer, I want to end a session from the app, so that its record is closed with a reason.
23. As a developer, I want sessions still running when the app closes to be ended and recorded as such, so that a closed window leaves truthful records.
24. As a developer, I want one model for the whole of a session, with no way to switch mid-session (ADR-0008), so that the cache and the cost stay whole.

### Past sessions

25. As a developer, I want to list past sessions in the app with date, provider, model, folder, turns and cost, so that I can find one again.
26. As a developer, I want to open a past session and read its conversation, so that I can see what was said and done.
27. As a developer, I want a past session's per-turn cost and token table in the app, with the same figures as `qm cost`, so that the app and the command line never disagree.
28. As a developer, I want a session record whose last line is incomplete to open with a notice, so that a crash does not lock me out of a session.
29. As a developer, I want a damaged record to say where it is damaged rather than show anything, so that a broken record is never shown as trustworthy.
30. As a developer, I want sessions written by the command line to appear in the app, and the reverse, so that there is one set of sessions.

### Inspector

31. As a developer, I want to list every request a session sent, with its turn, its size and whether it failed or was a retry, so that I can pick one to inspect.
32. As a developer, I want to see a request split into its parts (system prompt, tool definitions, each message, each tool result), so that I can see what it is made of.
33. As a developer, I want each part's size in characters and its share of the request's tokens, so that I know which parts are large.
34. As a developer, I want per-part token figures labelled as an estimated split of the provider's total, so that I know how far to trust them.
35. As a developer, I want to see which parts are new or changed since the request before, so that I can see what each step added.
36. As a developer, I want to see where the cached prefix ended, from the tokens the provider reported as read from cache, so that I can see what the cache covered.
37. As a developer, I want to be told when the cached prefix ended earlier than the request before it, so that I can spot what broke the cache.
38. As a developer, I want to see the raw bytes of the request as sent, so that I can see exactly what the model saw.
39. As a developer, I want those bytes verified against the hash of the bytes sent, and the view to refuse to show them when verification fails, so that the inspector never shows a guess.
40. As a developer, I want to open a part to read it in full, so that I can read a tool result the model got.
41. As a developer, I want the inspector to work on sessions from all three providers' wire formats, so that the view does not depend on where the session ran.
42. As a developer, I want the inspector to show the usage reported for the response to this request, so that I can match the request to what it cost.

### Context Usage Report

43. As a developer, I want to see, for the last request of each turn, how its context was split by category (system prompt, tool definitions, user messages, model replies, tool results), so that I know what filled the window.
44. As a developer, I want to see how each category grew across the session, turn by turn, so that I can see when a session got heavy.
45. As a developer, I want each turn's context shown against the model's context limit, so that I see how close the session came to the edge.
46. As a developer, I want the largest parts of the session's last request listed by size, with where each came from, so that I know what to cut next time.
47. As a developer, I want the report's figures labelled as an estimated split, so that I do not read them as the provider's own counts.
48. As a developer, I want the report to be derived from the record alone, so that it is right for any past session.

### Repricing

49. As a developer, I want to reprice a past session through another model's price table, so that I can see what the same tokens would have cost there.
50. As a developer, I want to pick any model in any provider's price table to reprice against, so that I can compare across providers.
51. As a developer, I want the repriced cost shown per turn and in total, in the target table's provider and unit, beside the session's own cost, so that I can compare them.
52. As a developer, I want a repricing to say that it cannot tell whether the other model would have done the work as well, or used the same tokens, so that I do not mistake it for a forecast.
53. As a developer, I want a repricing against a model with no price, or a model whose context limit the session exceeded, to say so, so that the figure is not misleading.
54. As a developer, I want a repricing to change nothing in the record, so that it stays a what-would-it-cost view.

### Suggestions

55. As a developer, I want suggestions drawn from my session records by fixed rules, so that I learn how to use models and sessions more cheaply.
56. As a developer, I want each suggestion to carry the figures that support it and the sessions it came from, so that I can check it.
57. As a developer, I want a suggestion when a session's turns repeatedly got no cache benefit, so that I can find what keeps breaking the cache.
58. As a developer, I want a suggestion when tool results fill most of a session's context, so that I can lower the tool output cap or read files in parts.
59. As a developer, I want a suggestion when a session ran close to its context limit, so that I know to start a new session sooner.
60. As a developer, I want a suggestion when a cheaper priced model in the same provider would have cost much less for a session's tokens, pointing to a new session on that model rather than a switch (ADR-0008), so that I can choose a model better next time.
61. As a developer, I want suggestions never to change anything by themselves, so that I stay in charge.
62. As a developer, I want suggestions to say nothing when there is nothing to suggest, so that they do not become noise.

### The app as a product

63. As a teammate, I want to install the app with one installer, so that I do not need a toolchain.
64. As a teammate, I want the app and the command line to share credentials, sessions and price tables under the Quartermaster home folder, so that logging in once is enough.
65. As a developer, I want the app to keep working when the core reports an error, showing the error, so that one bad request does not blank the window.

## Implementation Decisions

- **One core, two clients.** `qm serve` is a new command of the same executable. It owns sessions, tools, records and cost; the window only renders and sends input (ADR-0009). The command line is unchanged.
- **Prefactor: request capture per session.** Today every session wraps the process-wide `fetch` for its provider's base address, so two sessions on one provider would each record the other's requests. The capture, retry and response-scan wrappers are installed once and route each request to the session whose turn sent it, by an async context set around the turn. A request made outside any session's turn (model listings, logins) is not captured, as today.
- **Prefactor: the runner reports, it does not print.** The session runner sends what it now writes to stdout and stderr (reply text, tool calls, permission prompts, turn usage, warnings, failure lines) as typed events to a listener. The command line turns them into the same text as today, byte for byte; `qm serve` turns them into stream events. Permission answers come back through a function the client supplies, as today.
- **The serve API** is JSON over HTTP on 127.0.0.1, port chosen by the OS unless given:
  - At start `qm serve` prints one JSON line on stdout with its address; the shell reads it. The token is made at random at launch unless the test environment supplies one (`QM_SERVE_TOKEN`). The address the window opens carries the token in its fragment, which the page keeps in memory and sends as a bearer header on every API request. The page's own static files carry no data and are served without the token; every API request and stream needs it.
  - Requests whose `Host` is not the core's own address, or whose `Origin` is present and not the core's own, are refused with 403. Missing or wrong token: 401.
  - `qm serve` ends when its stdin closes, so the shell's exit stops it; on the way out it ends each running session with reason `app_closed`.
  - Endpoints (resource names, not paths, are the decision): providers and their models; sessions (list past and running, start one, read one's conversation); a running session's event stream; send a message; answer a permission prompt; interrupt; end; a session's cost table; its requests; one request inspected; its raw request bytes; its context usage report; its repricing against a named provider and model; suggestions.
  - The event stream is newline-delimited JSON over a streamed HTTP response (fetch, not EventSource, so it can carry the bearer header). Events: text delta, tool call, permission asked, permission decided, tool result summary, turn usage (the `turn_usage` fields plus the session total), warning, failure line, turn ended, session ended.
- **Derived views are pure functions of the record.** The Inspector, the Context Usage Report, Repricing and Suggestions each take a session's events (and price tables) and return plain data. The serve API returns that data as JSON; the UI only lays it out. None of them writes to the record.
- **Inspector model.** A request is rebuilt and verified with the existing rebuild. Parts are read from the rebuilt body for each wire format (Anthropic messages, chat completions, responses): system prompt, tool definitions, then each input item in order, each tagged with its category (user message, model reply, tool result). Each part has its characters, its estimated tokens and whether it is new, changed or the same as in the request before (matched by position and content hash). The reported usage of the response to the request comes from the assistant message that answered it.
- **Estimated Split.** A request's reported input total (input + cached-read + cache-write) is shared out over its parts in proportion to their characters. With no reported usage the local count is used and the figures say so. Always labelled estimated.
- **Cached prefix.** The prefix covered by cache is the leading parts whose cumulative estimated tokens fit within the reported cached-read tokens; the part where it ends is marked. When the provider does not report cached tokens, the view says the cache is not reported rather than showing none.
- **Context Usage Report** uses the last successful request of each turn: tokens per category by the estimated split, the total against the context limit recorded at session start or in the price table, and the largest parts of the session's last request with their turn and category.
- **Repricing** applies a target model's price row to each turn's recorded tokens, using the existing cost functions, and returns per-turn and total cost in the target table's unit, a notice that it cannot judge whether the other model would have done the same work in the same tokens, and flags for an unpriced target or a turn whose context exceeded the target's limit. Notional targets stay notional.
- **Suggestions** are a fixed list of rules, each a pure function over session summaries returning zero or more suggestions with figures and session ids. The first rules: repeated cache misses; tool results over half of context; context above the warning share; a priced model in the same provider at under half the cost for the same tokens. Thresholds are constants in one place. They run over the most recent sessions (default 20).
- **The UI** is a small web app with no framework beyond what the shell needs, bundled into the executable and served by `qm serve`. Built with Bun's bundler at build time. Views: session list, new session form, live session, past session (conversation, cost table, requests list), inspector, context report, repricing, suggestions.
- **The shell** is a Tauri v2 app that starts `qm.exe serve` as a sidecar, reads its address line, opens the window on it, and closes the sidecar's stdin on exit. It is the thin layer; nothing else lives in Rust. Building it needs the Rust toolchain.
- **No mid-session model switch** in either client (ADR-0008).

## Testing Decisions

- A good test drives the harness the way a client does and asserts on what a client can observe: HTTP responses and stream events, what is in the session record, what changed on disk. It does not assert on internal calls.
- **The seam is the HTTP boundary of `qm serve`**, with the existing fake providers behind it. Tests start the real `qm serve` (from source, or the built executable under `QM_CLI`) with a known token and a temporary home and project folder, then drive it with `fetch`. This mirrors milestone one's tests, which drive `qm run` against the same fakes; `test/harness.ts` and the fake providers are the prior art.
- The derived views are tested through the serve API on records produced by real sessions against the fakes, so the records are real. A few hand-written records cover cases a fake cannot easily make (an older record shape, a damaged record).
- Security is tested through the same seam: no token, wrong token, foreign `Origin`, foreign `Host`, all refused.
- The command line's existing tests must stay green unchanged after the runner prefactor; they prove the text output is byte for byte the same.
- Concurrency is tested by running two sessions on the same fake provider at once and checking that each record verifies and holds only its own requests.
- The UI gets a handful of Playwright tests that drive the page served by `qm serve` in installed Edge (`channel: "msedge"`, no browser download): start a session, see a reply stream, answer a permission prompt, open the inspector. Layout is not asserted.
- The Tauri shell is checked by hand (starts the core, closes it on exit, installer installs).

## Out of Scope

- Handoffs, memory and improvement proposals; chief and workers; skills and modes; MCP and extensions (later milestones).
- Switching model mid-session (ADR-0008).
- New providers and logins. Logging in still happens on the command line; the app points to the command.
- The SQLite index and search across sessions; suggestions read record files directly.
- Editing or deleting sessions from the app.
- An auto-updater and code signing for the installer.
- Command-line versions of the new views (inspector, context report, repricing, suggestions).
- macOS and Linux builds.
- The two items deferred from milestone one (the Anthropic manual run and the billing comparisons).

## Further Notes

- Seams and breakdown: built under the user's instruction to run the workflow end to end, then confirmed by the user on 2026-12-09: one new seam (`qm serve` over HTTP) plus a thin Playwright layer for the page, and the 12-ticket breakdown as built.
- The shell needs the Rust toolchain to build. Developer machines need not have it: the app and its installer are built in GitHub Actions (ADR-0009).

### Review fixes

From the two-axis review of milestone two (spec and standards):

- **Suggestions** (story 62; ticket 09). `cheaper_model` fires only when a session would have saved at least `THRESHOLDS.cheaperModelMinSaving` ($0.10, judged in dollars: the cost's unit or its `alsoIn` USD), and is now one suggestion per (session model → cheaper model) pair, listing its sessions, with figures `model`, `cheaper_model`, `sessions`, `cost`, `cheaper_cost`, `saving` (totals) and `cost_ratio`. Session rules run first, session by session; `cheaper_model` runs over all sessions after. `repeated_cache_misses` no longer judges a turn whose requests averaged under `THRESHOLDS.minCacheableTokens` (1,024 input tokens). Advice no longer says "history". Gathering a session's facts (price tables loaded once per provider, repricing against every priced model) moved from `suggestions-api.ts` to `sessionFacts`/`priceTables` in `src/suggestions.ts`; the route reads records through `recordPaths`/`readSession` in `src/sessions.ts`, which `openRecord` also uses. `contextReport` takes `null` for "no price table".
- **Inspector**: `cache.shorterThanBefore` compares the provider's cached-read tokens with the request before's (`cachedReadTokensBefore`, replacing `partsBefore`), so two estimated splits can no longer flag a break.
- **Exchange** (GLOSSARY, new): `src/conversation.ts` → `src/exchange.ts` (`exchange()`, `ExchangeItem`); `GET /api/sessions/:id` returns `exchange` instead of `conversation`; the page's heading and element id are "Exchange"/`#exchange`. `textOf` moved to `src/message-text.ts`, so the runner no longer imports a view module.
- **Streamed events** carry `cli: { out, err }`, what `qm run` prints for them, from `cliText` in `src/cli-output.ts`, which `printEvent` also uses (CLI output unchanged); the page shows those words rather than repeating the literals. `turn_usage.text` stays.
- `LiveSessionBusy` split into `SessionEnded`, `TurnRunning` and `PromptAlreadyDecided` (all still 409). End reasons are the `EndReason` union in `src/events.ts`.
- Copilot/Codex context limits from a listing: `listedContextLimit` in `src/gateway.ts`, used by `connect` and the models route. One error-unwrapping `request` in `ui/api.ts`; one `problemLine` in `ui/live.ts`.
- The app buffers the core's stdout (raw) until the first newline before reading the address line.
- Tests: security checks (no token, wrong token, foreign Origin, foreign Host) on the event stream, sending a message and answering a prompt; the token never in a record of a live session. A 30-second default test timeout (`test/setup.ts`, preloaded by `bunfig.toml`), and sandbox removal retries briefly on EBUSY.
