# Quartermaster

A coding-agent harness built for control over, and visibility into, what is sent to the model and what it costs.

## Language

**Session**:
One continuous conversation between a user and a model, with everything exchanged in it. A session is never rewritten; when it ends it stays intact.
_Avoid_: Chat, thread, conversation

**Session Record**:
The append-only log of everything that happened in a session, from which any request the session sent can be rebuilt exactly. It is the source of truth; every report and view is derived from it.
_Avoid_: Transcript, history, trajectory

**Exchange**:
What was said and done in a session, in record order, as a person reads it: the user's messages, the model's replies, tool calls and their results, permission decisions, interrupts, warnings and each turn's usage. Derived from the **Session Record**, leaving out requests and other bookkeeping.
_Avoid_: Conversation, chat log, transcript

**Worktree Session**:
A **Session** started in a new git worktree of its folder's repository, on a branch of its own (`qm/<short id>`), kept under Quartermaster's home, so it never writes into a checkout another session is writing in. Its record names the worktree and the commit it started from; when it ends, the worktree is removed only on the user's yes, and only when nothing is left in it.
_Avoid_: Sandbox, branch session, isolated session

**Chief**:
The session the user talks to, which may delegate jobs to **Workers** through its `delegate` tool and combines their reports.
_Avoid_: Orchestrator, main agent, parent agent

**Worker**:
A session started by a **Chief** to do one job and return a report, after which it ends. It starts from a **Brief** (its record's `started_from` names the chief and the tool call), has its own session record, model and cost, and cannot delegate itself.
_Avoid_: Sub-agent, child agent, teammate

**Brief**:
The job a **Chief** gives a **Worker**: its objective, acceptance criteria, dependencies, files in scope and limits, written to stand alone. It is the worker's first message.
_Avoid_: Task description, prompt

**Session Tree**:
A chief together with every worker it started, directly or indirectly. Cost is reported per session and per tree.

**Notional Cost**:
A cost figure worked out from published per-token prices for usage that was not billed per token, such as usage under a subscription. Always shown apart from real cost.
_Avoid_: Estimated cost, equivalent cost

**Skill**:
A named set of written instructions (a folder with `SKILL.md`, in the Agent Skills format) that a session loads only when it is invoked: by the model, which sees each skill's name and description in its system prompt, or by the developer as a slash command, `/name args`. A skill advises the model; it cannot stop it doing anything. A skill marked command-only is what other agents call a prompt template. An **Always-on Skill** is one the user's `skills.alwaysOn` names: its body is loaded into each new session's system prompt instead of being listed.
_Avoid_: Prompt template, command file, recipe

**Memory**:
A short fact that outlives any one session, kept as one markdown file with a type (`user`, `feedback`, `project`, `reference` or `mistake`). User memory belongs to one person; project memory belongs to a repository and is shared by everyone working in it. The files are the truth; a search index is derived from them. A session sees memory only through recorded parts: the memory index in its system prompt, **Memory Recall** notes and the memory tools. A changed memory is superseded, not deleted; one no longer wanted is retired, kept on disk. Each names the sessions it came from, whether the developer approved it and when it was last verified; it is a **Stale Memory** or in conflict when flagged so.
_Avoid_: Notes, knowledge base, context

**Stale Memory**:
A **Memory** last verified more than 30 days ago, or about a file that changed since. It is flagged in the Memory view and recalled marked "may be stale"; nothing removes it but the developer.
_Avoid_: Expired memory (an expired memory is past its `expires` date and is no longer recalled at all)

**Memory Recall**:
A recorded note appended before a user's message, naming the few memories that best match it and that the session has not seen yet: each one's id, description and score, not its text.
_Avoid_: RAG injection, context injection

**Extension**:
A TypeScript or JavaScript module, loaded when a session starts with no build step, that adds tools, slash commands, event handlers and dialogs. An extension changes what the model sees only by appending to the **Session Record** (ADR-0013).
_Avoid_: Plugin, hook, add-on

**Lookup**:
The two tools, `tool_search` and `use_tool`, through which a session reaches every tool not sent in full, such as extension and MCP tools. A looked-up tool's schema reaches the model as a tool result.
_Avoid_: Tool registry, deferred tools

**Resident Tool**:
A tool whose definition is sent in full in every request of a session, as opposed to one reached through the **Lookup**. The built-in tools are resident unless a config moves them behind the Lookup; an extension's tool is resident only when the config names it (the `tools.core` setting).
_Avoid_: Core tool (the **Core** is the `qm` process), always-loaded tool

**MCP Catalogue**:
What an MCP server offered when it last started (each tool's name, description, input schema and annotations), cached per server under `~/.quartermaster/mcp-catalogue/` with a hash of the server's config. The **Lookup** reads only matching cached catalogues. For a missing or stale catalogue, refresh the server in Settings → MCP and start a new session. A session starts the server on its first permitted tool call (ADR-0014).
_Avoid_: Tool cache, manifest

**Task List**:
The model's breakdown of the work into steps (pending, in progress, done), kept through a tool, pinned in the app and carried across a **Handoff**.
_Avoid_: Todo list, plan

**Working Line**:
The line in a live session's footer while a turn runs: how long it has run, what it waits on, the tokens it has used so far and how full the context is.
_Avoid_: Spinner, status bar, ticker

**Steer**:
A message queued while a turn runs, delivered after the current batch of tool calls and before the next request; no call is skipped. Recorded only when delivered.
_Avoid_: Interjection, injection

**Follow-up**:
A message queued while a turn runs, delivered when the agent would otherwise stop, so the turn goes on with it. Recorded only when delivered.
_Avoid_: Next message, chained prompt

**Improvement Proposal**:
A change to **Memory**, a **Skill**, an **Instruction File** or a **Prompt File** that a **Retrospective** drafts and that takes effect only after the user approves it. A memory proposal is reconciled against the nearest existing memories: add, update, supersede or nothing.
_Avoid_: Self-edit, learning, auto-update

**Retrospective**:
A last turn of a session in which its own model looks back on the session and drafts **Improvement Proposals**. It runs on `/retro`, and by default when a session of five or more turns ends; a session ending by **Handoff** drafts both in one turn.
_Avoid_: Review, reflection, post-mortem

**Handoff**:
A document that holds what a fresh session needs to continue the same work. The session's own model drafts it in a last turn (when drafting fails, it is built from the record by fixed rules and marked rule-built), the user may edit it, and drafting it ends the session. A new session is started from it, on the same or another model.
_Avoid_: Summary, compaction, checkpoint

**Model Switch**:
A change of a live session's provider, model, thinking level or context window between turns, recorded as `model_changed` and applied from the next request (ADR-0018). The session, its record and its tools stay the same; a **Handoff** starts a new session instead.
_Avoid_: Model change, re-model, rerouting

**Role**:
A kind of work (such as `explore`, `implement` or `review`) mapped to a model in the settings (`models.roles`), or answered by one pinned model for all (`models.pin`). The composer and a worker job may choose a model by role; the switch records the role as its reason (ADR-0026).
_Avoid_: Profile, tier, alias

**Fallback**:
A model the developer listed (`models.fallbacks`) to take a turn on when a request to another still fails with a rate limit or an overload after the gateway's retries. Recorded as a **Model Switch** with its reason and the error; never taken on any other failure, nor to a provider that is not logged in (ADR-0026).
_Avoid_: Failover, retry model, backup model

**Session Chain**:
Sessions linked by **Handoffs**, each started from the one before. Cost is reported per session and per chain. Not a **Session Tree**, which is a chief and its workers.
_Avoid_: Lineage, thread, continuation

**Compaction**:
Replacing older turns of a live session with a summary so the session can continue. The harness does not do this; it uses a **Handoff** instead.
_Avoid_: Auto-compact, summarisation

**Inspector**:
The view of one request of a session: the request split into its wire parts (system prompt, tool definitions, each message and tool result) with each part's size, what changed since the previous request and where the cached prefix ended, and the raw bytes as sent, verified against their hash. Where the record explains the sources, the view subdivides the same estimates into Base instructions, instruction files, the skills catalogue, sent slash-skill expansions, and sent MCP definitions, calls and results. These subdivisions are not additional tokens.
_Avoid_: Debugger, request viewer

**Rebuild Check**:
The check that a request's messages, rebuilt from the **Session Record**'s message events alone, equal the messages sent, one by one (ADR-0013). It runs beside the hash check in `qm request` and the **Inspector**, and on every record a test makes. The hash check proves the bytes are in the record; the rebuild check proves the record explains them.
_Avoid_: Message verification, replay check

**Context Usage Report**:
How a session's context window was filled, by category (system prompt, tool definitions, user messages, model replies, tool results), at each turn and as it grew across the session, with the largest parts listed by size.
_Avoid_: Context meter, token breakdown

**Estimated Split**:
A per-part token count made by sharing a request's reported token total out in proportion to local weights. GPT requests use o200k_base as a proxy, other models use character length. Image blocks receive a planning allowance of 1,024 tokens each. The total is the provider's figure; only the split is approximate, and it is always labelled as estimated.
_Avoid_: Token estimate, approximate count

**Tool Result Cost**:
What one tool result cost a session in input tokens over every request that carried it: a result is sent again in each request after it, so its cost is its size times the requests that resent it, or its mask line's size once it is masked. Counted locally, so always marked as estimated; ranked by tool and by call in the **Inspector**.
_Avoid_: Tool cost, result size, output cost

**Core**:
The `qm` process that owns sessions, tools, session records and cost. The CLI runs it directly; the desktop app runs it as `qm serve` and is only a client of it.
_Avoid_: Backend, server, daemon

**Suggestion**:
Advice the harness draws from session records by fixed rules, about how models and sessions are used, with the figures that support it. It changes nothing by itself.
_Avoid_: Insight, tip, recommendation

**Repricing**:
Running a session's recorded token counts through another model's price table to show what the same usage would have cost there. It cannot say whether the other model would have done the work as well, and says so.
_Avoid_: What-if cost, simulated cost

**Prompt File**:
A file holding one text the model reads: the system prompt, the Handoff drafting instruction, the rule-built Handoff template or a tool's description. Each has a built-in version, which the user or a project may replace with a file of the same name. A session's prompt files are read once, when it starts.
_Avoid_: Template, prompt override

**Instruction File**:
An `AGENTS.md` (or, where a folder has none, `CLAUDE.md`) that a session puts into its system prompt, headed by its path: the user's, then each folder's from the filesystem root down to the session's folder.
_Avoid_: Rules file, memory, context file

**Network Log**:
The append-only list, kept on this machine, of every call to a provider that is not a model request: logins, token exchange and renewal, model listings. Each line has the time, method, address with secrets masked, status, duration and size, never headers or bodies. Model requests are in **Session Records**, not here.
_Avoid_: Request log, traffic log

**Checkpoint**:
The recorded before and after of every change a turn made to the files in its session's folder: each change a `file_changed` event naming the tool call, with both contents kept by their SHA-256 in a store outside the project and away from git (ADR-0021). A session's starting state (HEAD and the dirty files) is recorded beside them.
_Avoid_: Snapshot, backup, stash

**Restore**:
Undoing a session's changes to its files, a turn's or a file's, by reverse-applying each change's hunks onto the file as it is now, in reverse call order, as `git revert` does (ADR-0021). Edits made since by the developer or another session stay; a file whose changed lines were changed since is a conflict and is left alone, never overwritten. A restore is previewed first and recorded as `restored` in the session it undoes.
_Avoid_: Rollback, revert, reset

**Stale-file guard**:
The rule that `edit` and `write` refuse to change an existing file unless it is as the session last saw it through `read`, `write` or `edit`, compared by SHA-256: "<path> changed since you last read it. Read it again before changing it." A file the session never saw is refused the same way; a new file is always allowed. What the session saw is in its record, so a continued session remembers it.
_Avoid_: File lock, conflict check

**Check**:
A command a project names in its config (`checks`: a name, a command, whether it is required, a timeout) that the harness runs, not the model, under the same permission check as a shell call: on `/verify` or Verify, after every turn that changed files, and on the starting state as the baseline. Its results are told to the model at the next turn in a recorded notice (`checks.tellModel`). Each result is recorded as `check_run` with its exit code, duration, output and the file state it ran on (ADR-0022).
_Avoid_: Test, hook, gate

**Verdict**:
What the record says of each **Check** on the files as they are now, a pure function of its events: `pass`, `fail-new` (failing now, not at the start), `fail-preexisting` (failing at the baseline too), `fail-known` (named in `checks.knownFailures`), `timeout`, `skipped` (not run, denied or stopped), `missing` (its command not found) or `stale` (it ran on another file state: a file the session changed, or HEAD moved, since). With a parser (`format`), a failure is judged per test: new, already failing at start, or known (`check:test`).
_Avoid_: Status, test result, score

**Verified**:
Said of a change only when there is a required **Check** and every required check passes on the current file state, a known failure excepted. A failure already there at the start still stops it until the developer marks it known.
_Avoid_: Done, green, passing

**Workflow**:
A file `.quartermaster/workflows/<name>.md` of **Stage**s in order, run with `/workflow <name>` (milestone thirteen). Starting one records `workflow_started` with the file as read (its skills' bodies included), and every move of its stages as `workflow_stage` events, never messages. Its state is a function of the record, and a **Handoff** carries it to the session started from it, a pending **Gate** included.
_Avoid_: Pipeline, playbook, process

**Stage**:
One step of a **Workflow**: its instructions (a **Skill**'s body may start them), the **Check**s that must pass before it is done, and optionally a **Gate**. Quartermaster sends its instructions; the model says it is done with `stage_done`; when that turn ends its checks are run, and it is done only when they pass (and its gate is approved).
_Avoid_: Step, phase, task

**Gate**:
The developer's approval a **Stage** waits for before the next one starts: asked in the app and on the command line, and answered only there, recorded as `workflow_gate { decision, by: "developer" }`. No tool, message, **Skill** or extension can pass one.
_Avoid_: Checkpoint, approval step, review

**Evaluation**:
A suite of coding tasks, each a folder with `task.json` (a repository and the revision to start from, the prompt, the checks, a time limit, an optional setup command), run by `qm eval run` on a chosen model: each task's **Trial**s in clean worktrees, recorded in `run.json` with the model, settings, harness version, outcomes, time, tokens and cost.
_Avoid_: Benchmark, test run

**Trial**:
One run of one evaluation task: a clean worktree at the task's revision, its setup, one headless session sent the prompt (yolo, in the worktree), then the checks. Its outcome is `completed` (**Verified**), `regression` (a required check passing at the revision fails now), `false-claim` (the model changed files and ended its turn, unverified), `failed` (unverified, no claim), `timeout` or `error` (the harness could not run it). Linked to its session's record by id.
_Avoid_: Attempt, sample

**Language Server**:
A process that answers questions about one project's code in one language (where a symbol is declared, where it is used, what errors a file has, what a rename would change) over the Language Server Protocol. One is started per project root on the first question and stopped when the session ends; for TypeScript it is TypeScript 7's own compiler, `tsc --lsp --stdio` (ADR-0025).
_Avoid_: tsserver, language service, LSP (the protocol, not the process)

**Summariser**:
A context rule that shows the model the evidence in one kind of command output instead of the whole of it: a test run's counts and failures, a type check's errors by file, `git status`'s paths by state, an install's result and warnings, or any output with its repeated lines collapsed. The whole output stays in the session's stored outputs, and the summary says where. It answers only for output it recognises, and passes anything else on unchanged. Each is switched on by name, for new sessions or in a replay.
_Avoid_: Filter, compressor, log parser

**History Summary**:
An experiment, off by default (ADR-0028): one user message, written by Quartermaster from the record and not by a model, sent in place of a session's oldest messages once a request passes a share of the context limit. It names the user's messages, the replies trimmed, and each tool call with where its full output is stored. Recorded (`history_summarised`) before the request that first sends it; the newest one recorded covers the conversation from its first message. Not a **Summariser**, which shortens one tool output, and not compaction: the record keeps every message.
_Avoid_: Compaction, compressed history
**Budget**:
A limit on what a session, a **Session Tree** or a day may spend, in one unit: an amount in a price table's unit (dollars, credits), billed or **Notional** and never the two added, or tokens. Checked before every request; reaching one pauses new requests across the whole tree until the developer raises it or stops. A turn whose price is unknown is not counted as nothing: the budget counts it in tokens and says its price is unknown.
_Avoid_: Spending cap, quota, limit
