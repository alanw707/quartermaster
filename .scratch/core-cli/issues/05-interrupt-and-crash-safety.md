# 05: Interrupt a turn; survive a crash

**What to build:** A developer can interrupt a running turn, whether the model is streaming or a command is running, and the session record says the turn was interrupted. A session whose process dies leaves a record that is readable up to its last event.

**Blocked by:** 04

**Status:** done

**Covers stories:** 13, 14, 37

- [x] Ctrl+C during a streaming reply stops the turn, keeps the session open, and returns to the prompt.
- [x] Ctrl+C during a shell command stops the command and its child processes on Windows.
- [x] An interrupted turn is recorded as interrupted, with whatever partial reply had arrived.
- [x] The next turn after an interruption sends a valid request, and its rebuild still verifies against its hash.
- [x] Killing the `qm` process mid-turn leaves a session record that every reading command can open; a torn last line is ignored with a notice.
- [x] Tests cover an interrupted stream and a killed process.

## Comments

**2026-12-08, done.** Notes for later tickets:

- **How an interrupt arrives.** `src/interrupt.ts`. In a terminal, Ctrl+C reaches qm as SIGINT (`process.on("SIGINT")`; Bun maps the Windows console's Ctrl+C event to it). Tests cannot send that on Windows (`child.kill("SIGINT")` terminates the process), so when the environment variable `QM_TEST_INTERRUPT_FILE` names a file, qm also polls for that file every 20 ms, calls the same handler, then deletes it. A test creates the file and waits for it to go. That is the only difference between the two paths; nothing reads the variable outside `onInterrupt`.
- **What Ctrl+C does.** During a turn: `Session.interrupt()` writes an `interrupt` event, then aborts the turn's `AbortController`, whose signal is passed to `runAgentLoop`. The stream stops; a running shell command is killed with its process tree (ticket 04's `taskkill /T /F`); a waiting permission prompt is answered "denied" (`permission` event with `by: "interrupt"`); any tool call reached after the interrupt is blocked without asking. The loop's `shouldStopAfterTurn` stops the turn once its tool calls have results, so no further request is sent. `turn_usage` is still written, and stderr gets `qm: the turn was interrupted.` (not the provider-failure line). The session stays open. Ctrl+C again before the turn has stopped ends the session (`session_end` reason `interrupted_twice`, exit 130). At the prompt, the first Ctrl+C prints a hint and a second within two seconds ends the session (`session_end` reason `interrupt`, exit 130).
- **Record.** New event `interrupt`: `{ turn, during, toolCallId? }`, `during` being `"reply"` (model streaming), `"tool"` (a tool running) or `"permission"` (prompt waiting). It is written when Ctrl+C arrives, so it comes before the turn's aborted `assistant_message`, or before the interrupted call's `tool_result`. The partial reply is that `assistant_message`, with `stopReason: "aborted"` and the text that had arrived. `turn` counts the session's turns from 1 (same numbering as `turn_usage.turn`). `permission.by` may now be `"interrupt"`. An interrupted tool call's `tool_result` has `isError: true` and text containing "interrupted".
- **The request after an interruption.** Pi drops an aborted assistant message when it builds the next request, so the model does not see the partial reply, and the request carries two user messages in a row (which the Anthropic API accepts). A tool call that was interrupted keeps its error result, so its `tool_use` is answered. Both cases are verified by `qm request` in the tests.
- **Stdin.** `LineReader.next(signal)` now takes an abort signal; the read in flight fills a shared buffer whoever waits for it, so a line typed after an abandoned permission prompt goes to the next turn, not to the prompt. `SessionOptions.readAnswer` gets the signal.
- **A crashed session's record.** A killed process leaves the record as it was after its last append: no `session_end`, and typically a trailing `request` (and its `block`s) with no `assistant_message`, or a `tool_call` with no `tool_result`. Every request in it still rebuilds and verifies. `readEvents` in `src/record.ts` ignores an incomplete last line and prints `qm: the last line of <path> is incomplete ...; it was ignored.` on stderr; a bad line anywhere else throws (`... is damaged at line N`). `readRecord(path, notice)` sends the notice elsewhere. Ticket 11's reading commands get this for free if they use `readEvents`. There is no resume.
- **Covered by automated tests** (`test/interrupt.test.ts`, through the test trigger, so the handler but not the SIGINT wiring): interrupt while streaming (record, partial reply, next turn's request verified byte for byte); interrupt during a shell command that started a grandchild process (`ping` via `Start-Process`), which is checked gone with `tasklist`; interrupt at a permission prompt; a process killed outright mid-stream, then `qm request` on its record, with and without a torn last line. All pass under `bun test` and against `dist/qm.exe`.
- **Checked by hand only:** a real console Ctrl+C (sent by the terminal, to a qm whose stdin was a pipe) during a streaming reply, under `bun run` and with `dist/qm.exe`: the turn stopped, the record had the `interrupt` event, the next turn ran. **Not checked:** Ctrl+C when stdin is the interactive console itself (whether the console read survives it), the double-press exits, and a real-console Ctrl+C during a shell command (where the console also sends Ctrl+C to the shell's own processes). These belong in the milestone's closing manual check (ticket 13).
