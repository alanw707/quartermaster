# Workers are sessions linked to a tool call

One session does one thing at a time on one model. To let separable parts of a piece of work run at the same time, on models chosen for each, a Chief delegates them to Workers through a resident tool, `delegate`. Each worker is a session of its own, so everything ADR-0003 promises of a session holds for it.

## Decisions

- **`delegate` is a resident tool**, sent in full, not behind the lookup, in a session whose settings turn it on (`workers.enabled`, default on). The runner appends it to the tool set last, after the built-ins, the extension tools `tools.core` names and the lookup's two, so its place never moves the cached prefix of what comes before it. Its description is `prompts/tools/delegate.md` (ADR-0012); its parameter descriptions stay in code (`src/workers/delegate.ts`).
- **One call takes 1 to 4 jobs**, `{ brief, model?, access? }`, and returns once every job has reported. The jobs of one call run at the same time; the runner stays sequential across calls, so the chief's record stays ordered.
- **A worker is a `Session` made in-process**, with its own record, model, unit and cost. Its record says where it came from: `started_from { kind: "brief", chief, toolCallId, job, access, text, prompt }`, written right after `session_start` as a Handoff's is. It has no `sessionId`: a worker continues no session, so it is never part of its chief's Handoff chain, and `startedFromHandoffOf` never mistakes it for a started Handoff.
- **The brief is the worker's first message**, framed by `prompts/WORKER.md` (`{{brief}}`, `{{access}}`), resolved once per call; `started_from.prompt` records its name, source and hash.
- **One level.** A worker never has `delegate`: its tool set is the chief's minus it, fixed at its start (ADR-0006). A continued session has `delegate` only if its recorded tool set has it; a continued worker never does.
- **The model** is `provider/model`, default the chief's current one. Every job's model is checked before any worker starts: the chief's own, or one `listModels` gives for a provider that is logged in. One that is not refuses the whole call as an error result, and no worker starts.
- **Read-only jobs** (`access: "read"`, the only access so far) are decided at the read-only level: `write` and `edit` are refused, and any other call runs only when it changes nothing or an "always allow" rule allows it, whatever the chief's permission level. A refusal is recorded as `permission { decision: "denied", by: "access", how: "access" }`; the worker is never asked.
- **The report** is the worker's last reply. The chief's `tool_result` is every job's report under one heading each, `## Job n of m (worker <id>, provider/model)`, in the call's order; a job with no reply says why. The worker's record ends with `session_end { reason: "reported" }`.
- **`delegate` needs no permission** itself: it only starts workers, whose own calls are each decided.
- **Integration is the developer's** (tickets 03 and 06): nothing a worker writes reaches the chief's folder without the developer's accept.

## Considered Options

- **A slash command the developer runs.** Rejected: separating the work is the model's to propose, and a tool call puts the delegation in the record where its result is.
- **Workers as extra turns inside the chief's record.** Rejected: one record per session keeps the rebuild check, the cost per model and the Inspector as they are; a record holding two conversations would need all three rebuilt.
- **`started_from { sessionId: chief }`, as a Handoff.** Rejected: every reader of `started_from.sessionId` would take the worker for the chief's successor in a chain.
- **Pass an unknown model through, as `qm run` does for the Anthropic API.** Rejected: here the model chooses the name, and a typo would cost a failed worker; a clear error lets it pick again.

## Consequences

- Concurrent workers send requests at the same time; each is recorded in its own record, because the request capture is per session (`withSessionFetch`).
- A worker's permission prompts are not yet routed to the chief (ticket 03); a read-only worker never asks.
- The tool definitions grow by about 760 characters (`test/tool-budget.test.ts`).
