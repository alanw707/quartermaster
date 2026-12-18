# Quartermaster architecture and tech stack

Quartermaster has two entry points into one TypeScript core. The Windows desktop app starts `qm.exe serve` as a local process. The command line runs the same executable directly. Both use the same agent loop, permission checks and session records.

## How the pieces fit together

```mermaid
flowchart TD
  subgraph Desktop["Windows desktop"]
    Host["quartermaster.exe · Rust and Tauri 2"]
    UI["WebView2 · Preact and Signals"]
    Host -->|hosts| UI
  end
  Host -->|starts| Server["qm serve · Bun HTTP server"]
  UI -->|authenticated HTTP| Server
  Server -->|server-sent events| UI
  Server --> Core["Session runner · TypeScript"]
  CLI["qm CLI"] --> Core
  Core <-->|requests and replies| Models["Anthropic · GitHub Copilot · Codex"]
  Core --> Tools["Project tools · shell · MCP servers"]
  Core --> Records["Local session records and tool output"]
  Server -->|history queries| Worker["Background history worker"]
  Worker -->|reads| Records
```

The diagram shows the main routes for chat and history. The desktop also uses native commands for features such as the folder picker and terminal. See [the desktop decision](adr/0009-desktop-app-on-tauri-with-qm-serve.md) and [local API access](adr/0010-qm-serve-accepts-only-the-app.md).

## Stack and source map

| Area | Technology | Start here |
| --- | --- | --- |
| Windows host | Rust, Tauri 2, Microsoft Edge WebView2 | [Application startup](../app/src-tauri/src/main.rs) |
| Interface | TypeScript, Preact, Preact Signals, CSS | [App layout](../ui/app.tsx), [state](../ui/state/), [styles](../ui/style.css) |
| Chat and terminal | Markdown-it, Highlight.js, xterm.js, portable-pty | [UI components](../ui/components/), [native tools](../app/src-tauri/src/tools.rs) |
| CLI and local API | Bun, HTTP, JSON, server-sent events (SSE) | [CLI](../src/cli.ts), [server](../src/serve/server.ts), [event stream](../src/serve/session-events-api.ts) |
| Agent loop and models | Pi Agent Core, Pi AI, Quartermaster provider adapters | [Runner](../src/runner.ts), [Codex](../src/codex.ts), [Copilot](../src/copilot.ts) |
| Tools and extensions | TypeScript tools, Model Context Protocol SDK, skills | [Tools](../src/tools/), [MCP](../src/mcp/), [skills](../src/skills.ts), [extensions](../src/extensions.ts) |
| Context and usage | GPT Tokenizer, recorded provider usage, local estimates | [Context](../src/context/), [Inspector](../src/inspect.ts), [cost accounting](../src/cost.ts) |
| Persistence | JSON Lines session records, session indexes, SQLite memory index | [Record writer](../src/record.ts), [session index](../src/session-index.ts), [memory index](../src/memory/index.ts) |
| Tests and delivery | Bun test, Playwright, GitHub Actions | [Tests](../test/), [CI](../.github/workflows/ci.yml), [Windows and npm release](../.github/workflows/app.yml) |

For exact dependencies, see [package.json](../package.json) and [Cargo.toml](../app/src-tauri/Cargo.toml). The lockfiles pin the resolved versions.

## Follow a turn

1. **Send a message.** The [desktop API client](../ui/api.ts) sends the request to a server bound to `127.0.0.1`. The server checks a bearer token on API requests. A CLI session can enter the runner directly.
2. **Prepare the model request.** The runner assembles instructions, conversation history and tool definitions. The selected provider receives that context, which may include source code and command output. See [what counts toward context](context-usage.md).
3. **Run tools and stream progress.** The core applies [permission rules](../src/permissions.ts) to tool calls. Results feed subsequent model requests. The desktop receives live events through SSE, so one user turn can show several model requests and tool calls.
4. **Inspect the result.** The session record preserves the events used to reconstruct requests and explain usage. The [Inspector API](../src/serve/inspector-api.ts) serves individual views. The [history reader](../src/serve/history.ts) sends expensive reads and reports to background workers.

Where a session stands (a turn, a drafting turn, checks, or waiting for a permission, budget, dialog or gate answer) is the runner's [phase](../src/session-phase.ts), which `qm serve` reads for the session list. Goals and workflow plans run in the core's [Plan Run](../src/plan-run.ts), which the desktop's Progress panel and `qm run --goal` both drive; while a plan is engaged it alone sends the workflow's stages.

## What persists across sessions

Quartermaster defaults to `%USERPROFILE%\.quartermaster` on Windows. [QM_HOME](../src/paths.ts) overrides that location. Keep this folder private because records and credentials can contain sensitive data.

- **Session history.** The [session record](adr/0003-session-record-is-the-source-of-truth.md) is the source of truth. An index lets the Inspector read selected parts of a large record. SQLite supports memory lookup.
- **Delegation.** A [worker](adr/0023-workers-are-sessions-linked-to-a-tool-call.md) has its own session linked to the chief's delegation call. The UI can show the team together while preserving separate histories and usage.
- **Handoff.** A [handoff](adr/0002-handoffs-instead-of-compaction.md) starts a fresh session with a summary. The UI can keep the conversation in one tab without resending the entire previous transcript.

## Build and distribution

[Bun compiles the core](../scripts/build.ts) into `qm.exe`. The [desktop build](../scripts/build-app.ts) pairs it with the Tauri host, `quartermaster.exe`. Keep both executables together when using the portable ZIP. GitHub Actions builds and tests the Windows package and publishes the installer, portable ZIP, standalone CLI and npm packages.

See [build from source](guide.md#build-from-source), [testing](guide.md#tests), [installation](install.md) and the [architecture decision records](adr/).
