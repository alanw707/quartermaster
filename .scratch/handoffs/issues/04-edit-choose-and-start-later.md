# 04: Edit the Handoff, choose the model, start later

**What to build:** Before the new session starts, the developer can edit the Handoff in `$EDITOR` (Notepad when unset) and change the provider, model, folder and permission level. A Handoff left unstarted can be started later with `qm run --from <session-id>`. A Handoff starts at most one session.

**Blocked by:** 02

**Status:** done

**Covers stories:** 17 (edit), 18, 19, 20, 21, 23, 24, 25

- [x] `qm run` offers `[s]tart · [e]dit · [q]uit`. Edit writes the text to a temporary file, runs `$EDITOR` on it (Notepad when unset), reads it back and shows it again. The temporary file is removed afterwards.
- [x] Both texts are kept: the drafted one in the old session's drafting turn and `handoff` event, the final one in the new session's `started_from`.
- [x] Start asks for provider, model, folder and permission level, each defaulting to the old session's. The model list and context limits come from the same sources as `qm models`; ADR-0008 still holds inside each session.
- [x] `qm run --from <session-id>` reads that session's Handoff and offers the same choices. A session with no Handoff is refused with a clear message.
- [x] "Start from Handoff" scans for a `started_from` naming the old session and refuses a second start, naming the session already started from it.
- [x] Tests through `qm run`: `$EDITOR` pointed at a small script that rewrites the file; the edited text in `started_from` and in the first request; starting on another model and on another provider; `--from` on an unstarted Handoff; a second start refused; `--from` on a session with no Handoff.

## Comments

**2026-12-08, done.** Tests: `test/handoff-start.test.ts` (with `test/fake-editor.ts` as `$EDITOR`), all through `qm run` against the fakes; the core refusal is also checked by calling `startFromHandoff` directly. `test/handoff.test.ts` now answers the four start questions with empty lines.

### The refusal of a second start (for 06 and 07)

- `startFromHandoff` throws **`HandoffAlreadyStarted`** (`src/handoff.ts`), a subclass of `Error` with `sessionId` (whose Handoff) and `startedSessionId` (the session already started from it). Its message names both. The serve API (07) should map it to 409, carrying `startedSessionId`.
- The scan is `startedFromHandoffOf(sessionId): string | undefined`, exported for clients that want to refuse before asking anything (`qm run --from` does). It reads only the first two lines of each record, since the runner writes `started_from` second.
- `startFromHandoff` scans twice: before `connect` (a refusal costs nothing), and again just before `new Session`, which writes `started_from` synchronously. So two starts in one process (two serve requests) cannot both pass. Starts in two processes at once (`qm run --from` and the app) are not guarded; no lock file was added.

### How the start choices are gathered

- **Core:** `startFromHandoff(handoff, { text?, provider?, model?, cwd?, permissionLevel?, toolOutputCap?, onEvent, readAnswer? })`, unchanged from 02. Each setting left out is the old session's. The core does not validate the model against a listing; `connect` refuses what the provider refuses.
- **Model list:** `listModels(provider)` in the new `src/model-list.ts`, the same sources as `qm models` (Copilot and Codex listings, Pi's table for Anthropic), each with the context limit a session would measure against (for Copilot, the prompt limit, ADR-0004). `GET /api/providers/:name/models` now calls it too. It throws `CopilotError`, `CodexError`, or `GatewayError` (no Anthropic key).
- **`qm run`** (`src/handoff-cli.ts`): `showHandoff`, `chooseStart` (`[s]tart · [e]dit · [q]uit`), `editText` (temp file, `$EDITOR` split into words with quotes honoured, Notepad when unset; an editor that fails or leaves the file empty keeps the text; BOM and CRLF stripped, ends trimmed), then `chooseSettings`: provider, then the model list printed with limits, then model, folder (relative to the current folder, must exist), permission level. Each shows its default in brackets; an empty line keeps it; a bad answer is asked again; input ending is quit. Auto-continue (06) should skip all of this and call `startFromHandoff` with no settings, which are then the old session's.
- **`qm run --from <session>`** reads the Handoff with `readHandoff`, refuses a session with no Handoff or one already started (before showing anything), then offers the same choices. It refuses `--provider`, `--model` and `--permissions`, since those are chosen at the start; `--tool-output-cap` still applies.

### Not covered by tests

- Notepad as the default editor (it would open a window).
- A terminal editor such as vim while `qm`'s `LineReader` holds stdin: check by hand in ticket 10.

**2026-12-09, closed: two processes starting the same Handoff.** `startFromHandoff` now makes its second check and writes `started_from` while it holds a claim, `<old-id>.start-claim` beside the records, created only if it does not exist (`src/handoff-claim.ts`). A start in another process waits for the claim and is then refused with `HandoffAlreadyStarted`; a claim older than 10 s, left by a start that died, is taken over. Tests: `test/handoff-claim.test.ts`, and two `qm run --from` at once in `test/handoff-start.test.ts`.
