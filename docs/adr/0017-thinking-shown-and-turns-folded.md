# Thinking is asked for and shown; finished turns fold

A model that can reason is asked to think at `thinking` (medium by default), with a readable summary where the provider gives one. The app shows its thinking as a timed line that opens to the summary, and folds each finished turn into one "Worked for 41s" line between the developer's message and the model's last reply.

**The problem (2026-12).** Quartermaster never set Pi's `reasoning` option, so:
- Codex reasoned anyway but sent its thinking encrypted, with no summary;
- the app dropped thinking blocks, so a long pause showed nothing at all;
- every tool card, result, permission line and usage line of every turn showed at once, which made long sessions hard to read.

Pi, Codex and Claude Code each time a turn and fold its work behind one line you can open.

**Decisions:**
- **`thinking`** is a setting: `off`, `minimal`, `low`, `medium`, `high` or `xhigh`, as Pi names them, with `medium` as the default.
  - It is sent as Pi's `reasoning` option, only to a model Pi marks as able to reason. Pi asks Codex for `summary: "auto"` with it.
  - `off` is sent as Pi sends it: `thinking: {type: "disabled"}` to Anthropic.
  - The level is recorded with the session's settings. A continued session keeps it; a record made before the setting existed continues with `off`, as its requests were sent.
- **Thinking is timed, not sent.**
  - The runner times each thinking block from Pi's `thinking_start` to `thinking_end`, streams its pieces as `thinking_delta`, and records the total beside the reply as `assistant_message.thinkingMs`.
  - `thinkingMs` is a field of the record event, not of the message, so the requests rebuilt from the record are unchanged (ADR-0003).
  - The exchange shows a `thinking` item before the reply. Its text is empty when the provider sent the thinking encrypted.
  - The command line keeps stdout for the exchange, and prints `(thought for 12s)` on stderr.
- **Finished turns fold.**
  - A turn runs from a message the developer sent to the next one.
  - When it has finished, its thinking, tool calls and results, the replies between them, extension and recall notes, permission lines and usage all fold into one line: "Worked for 41s · 6 tool calls".
  - A command's output shows only in its open card (ADR-0034). With **Keep command output closed** switched off, a live preview stays visible, and its containing turn stays open to preserve the reader’s scroll position and text selection. The developer can fold it manually. Reopening history never expands old turns just to show previews.
  - The developer's message and the last reply stay shown, as do warnings, failures, dialogs and interruptions.
  - The running turn shows everything as it comes, with a "Working 12s" timer.

**Rejected:**
- **Showing only what models already send:** Codex would still send nothing readable.
- **Folding only the tools:** the replies between tool calls are as noisy as the calls.

**Then:** switching the model, the thinking level or the context window from the composer during a session is ADR-0018's.
