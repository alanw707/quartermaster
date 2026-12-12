# Spec: Lean context (milestone seven)

Written 2026-12-11 from the roadmap section of the same name and a map of the code it touches. Fewer tokens sent per request, each saving measured on a replayed record.

## Problem

- Output over the cap (30,000 characters, `src/tools/cap.ts`) is cut to its head and the rest is thrown away. The model cannot get at the rest, and a failed build's error is usually in the part cut off. The developer cannot see it either: the record holds only the cut text.
- A shell command that reaches its timeout is killed and lost (`src/tools/shell.ts`).
- `read` has no range. A large file comes back whole, or cut at 30,000 characters.
- Every tool result stays in every later request, however old.
- The Inspector says the cache broke, not why. `prefixChange` in `src/warnings.ts` already knows, for the per-turn warning only.
- Nothing measures what a change to any of this saves.

## Solution

Tool execution and context selection become separate steps:

1. **A tool runs once** and reports its full result, call ID and status.
2. **The full output is kept** in an Output Store: a small interface, files under the session's folder for now.
3. **A preview rule** decides what the model sees of a new result: all of it, a preview with a path to the rest, a slice, or an outline. It runs where `capResult` runs today, after extensions' `tool_result` handlers and before the result is recorded. What it chose is what is recorded, and the request rebuild is unchanged.
4. **A masking rule** decides, when a request is assembled, which older results go as a one-line reference. It is the only step that sends something other than the recorded message, so it records its decision before the request goes (ADR-0020, to be written in slice 7), and the rebuild check applies it.

Each rule records which rule ran, why, and a reference to the full output (its SHA-256). A replay over the record recomputes the requests with any rule switched off or on, without running a tool or calling a provider. It reports the tokens saved and rebuilds the recorded requests byte for byte.

## Implementation decisions

### 1. The Output Store

- Interface: `put(text) → { sha256, chars, path }`, `get(sha256) → text | undefined`, `has(sha256)`. One implementation, `FileOutputStore`, writes `<sessionsDir>/<sessionId>.outputs/<sha256>.txt` once (a content hash, so the same output is stored once per session).
- Every text tool result is stored, not only the large ones, so a replay can switch any rule off. Images are not stored. Their blocks pass through as today.
- Deleting a session deletes its outputs folder (ADR-0019). A recovered session keeps it.
- The model may `read` and `grep` its own session's outputs folder without a permission prompt. The folder is read-only to every tool.

### 2. The preview rule's seam

- `src/context/preview.ts`: `type PreviewRule = (result: FullResult, ctx: { cap, toolName, args, isError }) => Shown | undefined`. `Shown` is the content the model gets plus `{ rule, reason }`. Rules are pure and deterministic, with no clock and no file system.
- The runner's `afterToolCall` runs extensions, stores the full text, then the first rule that answers. Rules run in a fixed order, and the session's list is recorded in `session_start.previewRules` so a continued session keeps its rules (as the tool set is kept, ADR-0006).
- Recorded on the result: `tool_result.message.details.shown = { rule, reason, sha256, chars }`. `details` is not sent to the model: check this against each wire in slice 1, and record it in an event beside `tool_result` instead if any wire sends it.
- Slice 1 moves `capResult` behind this seam as the rule `cap` with no change in output. Every existing test still passes unchanged: that is the slice's check.

### 3. Replay

- `src/context/replay.ts`, a pure function over a record's events and an Output Store: `replay(events, store, { preview: rules, masking: rule|null }) → { requests: { index, messages, estimatedTokens }[], total }`. It swaps each `tool_result`'s content for what the given rules would show, from the stored full output.
- `qm replay <session> [--off <rule>] [--only <rule>]` prints the requests' estimated tokens per rule set, the difference from the recorded run, and a verification line: with the recorded rules, every request rebuilds byte for byte (`rebuildRequest`, `checkMessages`).
- Estimates are chars/4, marked "≈", as the Inspector does. A record from before this milestone has no stored outputs, so its replay says so and measures only the rules that need no full output (masking).

### 4. Output over the cap goes to a file (rule `preview`, replaces `cap`)

- Over the cap, the model gets the first 40 lines and the last 40 lines (the two ends share the cap), the total lines and characters, and the full output's path, to search with grep or read.
- A failed result (error or a non-zero exit code) keeps proportionally more of the tail: 20 lines of head, 80 of tail.
- Not for `read`: a large read keeps the cap until section 8 gives it a range and an outline.
- grep, find and ls keep their own line cap and notice: they stop collecting at the cap, so they have no full output to point to.

### 5. Head and tail on the shell call

- `shell` gains `head?: number` and `tail?: number` (lines). Given, the model gets only those lines plus "N lines not shown; the full output: <path>". The developer's live view still shows everything.
- A new argument changes the tool's definition, so only new sessions get it (ADR-0006). A continued session sends its recorded definition.

### 6. A timed-out command moves to the background

- At its timeout a command is not killed. Its result says "still running as job 3 after 120 s", with the output so far (through the preview rule).
- A new tool `job` takes `{ id, wait?: seconds, stop?: boolean }` and returns the status, the exit code once done, and the output since the last poll (through the preview rule). It is a core tool.
- Jobs end with the session (process tree killed, as now). At most four at once. A fifth timeout kills the command as today and says why.
- The Exchange shows a running job as one line in the Working Line's place, its latest lines expandable.

### 7. Old tool outputs are masked (ADR-0020)

- When a request's estimated size passes 60% of the context limit, results older than the last ten tool calls are masked: the content becomes `[Output of <tool> <subject>, <chars> characters, not resent: <path>]`.
- Masking runs in batches to keep the cached prefix: once triggered, it masks everything older than the newest ten, and does not run again until the size passes the threshold again. Each batch breaks the cache once, not on every request.
- Recorded before the request goes: `context_masked { beforeRequest, toolCallIds, rule, reason }`. The rebuild check applies the masks in force when it rebuilds a request. `convertToLlm` stays an identity. Masking uses Pi's `transformContext`, driven only by recorded `context_masked` events.
- ADR-0020 records that what is sent stops being everything recorded, and why this keeps ADR-0003 (rebuilt from the record, by a fixed recorded rule) and differs from compaction (ADR-0002: nothing is summarised and nothing is rewritten).

### 8. A large read with no range returns an outline

- `read` gains `offset?` and `limit?` (lines). A file over 2,000 lines or the cap, read with no range, returns an outline: each line that opens a declaration (a language-agnostic pattern list: `function`, `class`, `def`, `export`, `interface`, `type`, `fn`, `impl`, Markdown headings), with its line number, plus the file's length and "Read a range with offset and limit."
- This is a tool change, so new sessions only (ADR-0006). Semantic outlines are milestone eleven.

### 9. The Inspector says why the cache missed

- For a request with `cacheMiss`, the Inspector names the first changed part using `prefixChange`: the model, the tool definitions, the system prompt, message k (with its part label), or a recorded `context_masked` batch. Where nothing in the prefix changed, it says "the provider's cache expired or was evicted" (five minutes idle, for Anthropic).

### Not decisions here

- SQLite, semantic ranking and model-written summaries (roadmap: outside milestone seven).
- The 7B measurements beyond this milestone's replay.

## Testing decisions

- **A good test here** runs real `qm` against the fake provider (`test/harness.ts`, `test/fake-provider.ts`). It asserts what the model was sent (`fake.requests`), what was recorded, and that `checkRecords` passes after each test, as every sandboxed test does now.
- **Pure functions get unit tests:** each preview rule, the outline, the masking decision (threshold, batch, newest kept), and `replay` over a fixture record.
- **Replay fixture:** `test/fixtures/records/` gains a recorded session with large outputs, a failed build and a long run of reads, written by a fixture writer against the fake provider, so it is regenerated, not hand-edited.
- **Each rule's test** replays the fixture with the rule off and on, asserts a saving, and asserts that the recorded rules rebuild every request byte for byte.
- **The seam's test** (slice 1): the whole existing suite passes unchanged after `capResult` moves behind it.

## Slices, in order

Each is one pull request, landing on main and usable alone. Tickets are in `issues/`.

1. **The Output Store and the preview seam.** `cap` moved behind it, unchanged output, `details.shown` recorded.
2. **Replay.** `replay()` and `qm replay`, with the fixture record.
3. **Output over the cap goes to a file.**
4. **Head and tail on the shell call.**
5. **A timed-out command moves to the background.**
6. **A large read returns an outline.**
7. **Masking, with ADR-0020.**
8. **The Inspector names the cache miss's cause.** Needs only slice 1, so it can run alongside 3 to 6.

## Out of scope

- A Context Engine beyond the two steps here.
- Changing a continued session's tools or rules.
- Compaction or summaries (ADR-0002).
