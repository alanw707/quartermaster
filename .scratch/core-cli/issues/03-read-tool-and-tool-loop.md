# 03: Read tool and the tool loop

**What to build:** The agent can read files in the session's folder. This brings in the tool loop: the model asks for a tool, the harness runs it, records the result and sends it back. The tool definitions sent to the model are the small fixed set for the session (ADR-0006), and large tool output is capped before it reaches the model.

**Blocked by:** 01

**Status:** done

**Covers stories:** 7, 15, 33

- [x] When the model calls the read tool, the file's content is returned to it and the turn continues to a final reply.
- [x] The tool call and its result are written to the session record before the next request is sent.
- [x] The tool definitions in every request of a session are the same fixed set: read, write, edit, shell. Tools not yet built in this ticket return a clear "not available" result.
- [x] Tool output above a configurable cap is cut before it reaches the model, and the model is told that it was cut and by how much.
- [x] Reading a missing file returns an error result to the model and does not end the session.
- [x] Tests cover a read call, a capped output and a missing file through the fake provider.

## Comments

**2026-12-08, done.** Notes for later tickets:

- **Tool module.** `src/tools/index.ts` exports `createTools(context)`, which returns the fixed set in the order read, write, edit, shell, and `toolDefinitions(tools)` for the record. `src/tools/context.ts` holds `ToolContext` (`{ cwd }`) and `resolveInFolder`, which rejects paths outside the session's folder. `src/tools/read.ts` is the read tool. `src/tools/pending.ts` holds write, edit and shell as definitions whose `execute` throws "not available"; ticket 04 replaces them with real tools of the same names and deletes the file. Changing a definition's description or schema there is fine, since the set is only fixed within a session.
- **A tool reports failure by throwing.** Pi's loop turns the thrown message into an error result (`isError: true`) for the model.
- **Record events.** `tool_call` has `toolCallId`, `name`, `arguments`, and is written before the tool runs. `tool_result` has `message`, the Pi `ToolResultMessage` exactly as it is sent back (`role: "toolResult"`, `toolCallId`, `toolName`, `content`, `details`, `isError`, `timestamp`), and is written before the next request. So the messages of any request are, in order, the `message` field of every `user_message`, `assistant_message` and `tool_result` event before it. `tool_call` repeats what is already in the `assistant_message` content and is not needed for a rebuild. `session_start.tools` now holds each tool's `name`, `description` and `parameters`, and `session_start.toolOutputCap` holds the cap.
- **Cap.** Counted in characters of text, not tokens; default 30,000; set per session with `qm run --tool-output-cap <n>` (not yet in the usage text, to keep `cli.ts` edits small while other tickets are open). It is applied in the loop's `afterToolCall` hook (`capResult` in `src/tools/cap.ts`), so it covers every tool, including error output. A cut result gets a notice appended to its text and `details.cut = { totalChars, keptChars }`. Ticket 04's permission check belongs in `beforeToolCall`, which is still unused.
- **Tools run one at a time** (`toolExecution: "sequential"`), so each call's `tool_call` and `tool_result` sit together in the record, and ticket 04's prompts will not overlap.
- **Printed output.** Each tool call prints one line to stdout, `[name] {arguments as JSON}`, on its own line.
- **Read tool limits.** It reads the whole file as UTF-8 text and takes only `path`. There is no line range and no check for binary files; the cap is the only guard on size.
- **Fake provider.** A script may carry `toolUse: { id?, name, input }`, which ends the reply with a `tool_use` block and stop reason `tool_use`. With empty `chunks` the reply is the tool call alone. Scripts without it behave as before.
