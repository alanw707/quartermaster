# 09: Markdown, tool cards and diffs

**What to build:** The conversation becomes readable:
- **Replies** are rendered as markdown, with HTML disabled, and code blocks are syntax-highlighted.
- **Tool calls** are collapsible cards:
  - `edit` and `write` show the file and a line diff;
  - `shell` shows the command, exit code and output;
  - `read`, `grep`, `find` and `ls` show what they looked at.

  The full output is a click away.
- **Permission prompts** show a diff for `edit`/`write`, and offer "always allow" (ticket 04's route).

**Blocked by:** 07

**Status:** done

**Covers stories:** 20 (app), 36–38

- [x] Markdown in a reply can never inject HTML or script. Test it with a reply containing `<script>` and an `onerror` image.
- [x] The highlighter loads only the languages that appear in a reply.
- [x] `write` on a new file shows all lines as added. `write` over an existing file diffs against what was there before the call. The core includes that old content in the event when it is under the tool output cap.
- [x] Unknown tools (from milestone five) get a generic card with their arguments as formatted JSON.
- [x] Playwright tests:
  - markdown and code rendering;
  - an edit card's diff;
  - a shell card;
  - a permission prompt's diff and "always allow" making a rule.

## Comments

**2026-12-09, done.** Built first without the "always allow" button, while ticket 04 was not merged. Then `milestone-4-daily-driver` (tickets 01–08) was merged in and the button wired; see "Always allow, after the merge" below.

### Always allow, after the merge

- **The button** (`ui/components/permission-prompt.tsx`). Any call but a shell call gets "Always allow <tool>": one click answers `always`, and the core saves `{ tool }`. A shell call gets "Always allow…". It opens a box labelled "Always allow commands starting with", filled with the core's proposal, to confirm or edit. "Save rule and allow" posts `{ answer: "always", prefix }`, and "Back" returns to the buttons. A refusal is shown under the box, for example the 400 for a prefix that chains commands. A shell command with nothing to propose gets no "Always allow…" button.
- **The proposal comes from the core.** `permission_asked` for a shell call carries `proposal` (`proposePrefix(command)`, the same function the answer route and `qm run` use), and so does `stream_opened.session.permission`. The page never re-implements the rule. It is a new field on the event, sent to the page only, never to the model.
- **`LiveSession.answer(toolCallId, answer, prefix?)`** in `ui/state/sessions.ts` posts `"always"` with the optional prefix. It returns the core's refusal so the prompt can show it.
- **The saved rule is shown afterwards** as the line `qm run` prints: "(always allowed from now on: shell commands starting with "Write-Output", saved in <file>)", from `permission_decided`'s `cli`. A later call let through by the rule shows "shell: allowed (by rule)". The past-session view appends the saved rule to its permission line.
- **Read-only decisions are hidden.** Since 04, `read`, `grep`, `find` and `ls` get a `permission_decided` (`how: "read_only"`). The live log and the exchange show no line for it: the card already says the call ran.
- **The Playwright test** is `'always allow' on a prompt saves a rule…` in `test/ui-rendering.test.ts`:
  - "always allow" on a write;
  - "always allow" on a shell call: the proposed prefix is checked, a chained prefix is refused and said so, then the rule is saved;
  - the next write and the next matching command run without a prompt;
  - both rules are in `.quartermaster/permissions.json` and shown in the log.
- **Selector change:** two lines of `test/ui.test.ts`, and this ticket's own tests, now find the Allow button with `{ name: "Allow", exact: true }`. Playwright matches names by substring, so "Always allow write" would also match "Allow".
- **The merge itself:** `previous` capture stays at `tool_execution_start` in the runner, beside ticket 04's decision code and ticket 02's constructor. `PendingPrompt` carries `arguments` (04), `previous` and `proposal`. 08's layout, tabs and drawer use `LiveView`/`Live` and `ExchangeList` unchanged. The bundle split works with them, and `test/ui-layout.test.ts` passes.

### What was built, and where

- **The core: a write's old content** (`src/tools/previous.ts`, `src/runner.ts`). As a `write` call starts (`tool_execution_start`, before the permission check), the runner reads what the file holds. It records that as `previous` on the record's `tool_call` event, and on the `tool_call` and `permission_asked` events:
  - `null`: there was no file;
  - `{ text }`: the file's content, when it is within the session's tool output cap;
  - `{ omitted: "too_large", chars }`: the file is over the cap. A file over four bytes per character of the cap is not read at all, and gets `bytes` in place of `chars`.

  A path outside the folder, a folder, or an unreadable file gives no `previous`; the call itself then fails and says why. `previous` is never in a message, so the requests and their rebuild from the record are unchanged (ADR-0003). `test/write-previous.test.ts` checks this: each request the fake received rebuilds and verifies byte for byte, and none contains the old text. `exchange()` passes `previous` on to the `tool_call` item. `LiveSession.pendingPrompt` (`src/serve/live-sessions.ts`) now carries the prompt's `arguments` and `previous`. So `stream_opened.session.permission` can be shown as a diff by a page that opens while the prompt waits.
- **The page:**
  - `ui/components/markdown.tsx`: replies as markdown, through markdown-it with `html: false`.
  - `ui/highlight.ts`: highlight.js core, with 19 languages and their usual aliases. Each language is its own `import()`.
  - `ui/components/diff.tsx`: a line diff from `diffLines`. Runs of unchanged lines longer than 3 lines of context each side fold to "… N unchanged lines". It shows line numbers for a whole file (`write`), and none for an edit's snippet.
  - `ui/components/tool-card.tsx`: the cards.
  - `ui/components/permission-prompt.tsx`: the prompt.
  - `ui/components/exchange.tsx`: `ExchangeList` puts each result inside its call's card (`resultsInCards`). The live log does the same across recorded items and streamed ones. A reply renders as markdown, and the `continued` item (ticket 06) renders as a labelled separator line (`role="separator"`, "continued").
  - `ui/views/session.tsx` and `ui/views/live.tsx` only switch to these components. `ui/state/sessions.ts` keeps `toolCallId` and `previous` on `tool` entries and the whole prompt on `prompt` entries.
- **The cards.** Each card is a `<details>`, open at first, headed by the tool, what it worked on and a status:
  - `edit`: the path, "+a -r" and the diff of `oldText` to `newText`.
  - `write`: the path, "+a -r" and the diff against `previous`. A new file shows every line added. An old content too large to carry, or not recorded (a record from before this ticket), shows a note and the new content.
  - `shell`: the command, "exit N" and the first 20 lines of output. The card is marked failed on a non-zero exit.
  - `read`: the path and how many lines it read.
  - `grep`: `/pattern/ in path, glob`.
  - `find`: `pattern in path`.
  - `ls`: the path, or `.`.
  - Any other tool: its arguments as formatted JSON.

  Every card has "\<tool\> result: N characters" as a folded `<details>` holding the full output, as the old result item had.
- **Prompts.** A `write` or `edit` prompt shows the description's first line ("Permission needed to write x (N characters):") and the diff. Every other prompt shows the whole description, as before.
- **The bundle is split** (`src/serve/bundle-ui.ts`): `bun build --splitting` into a temporary folder. `qm serve` serves the entry as `/app.js` and each chunk under `/chunks/` (`src/serve/server.ts`). All of it is still inlined in `qm.exe`. The new tests pass against a `qm.exe` copied alone into an empty folder (`QM_CLI=…`).
- **Libraries**, pinned exactly in `dependencies`: `markdown-it` 15.0.3, `highlight.js` 11.12.0, `diff` 9.0.0. All three ship their own types.
- **Tests:**
  - `test/ui-rendering.test.ts`, seven Playwright tests (the seventh, "always allow", added after the merge):
    - markdown and highlighted code in a past session, with `<script>`, an `onerror` `<img>`, a `javascript:` link and an image: nothing made, nothing run, only the `typescript` chunk fetched;
    - a streamed reply as markdown;
    - edit and write cards' diffs (an existing file, a new file), the full output a click away, a card folding;
    - a shell card (command, exit code, output) with read, `grep` and unknown-tool cards;
    - the continued marker;
    - write and edit prompts as diffs, still a diff after the session is opened again mid-prompt.
  - `test/write-previous.test.ts`: the core part.
  - `test/runner-events.test.ts` and `test/serve-live.test.ts`: their exact event lists gain `previous: null`. A reopened stream's `session.permission` gains `arguments` and `previous`.
  - `test/ui.test.ts` is unchanged and passes.

### Bundle size (minified)

| | `app.js` bytes | gzipped |
|---|---|---|
| before (ticket 07) | 56,485 | 17,850 |
| after | 192,898 | 73,378 |
| after the merge with 01–08 (their own page code included) | 206,673 | 77,268 |

On top of that come 19 language chunks, 77,591 bytes in all (0.6 to 13.5 KB each, 31,382 gzipped). A page fetches only the chunks its replies name.

Most of the growth is markdown-it, about 101 KB alone (42 KB gzipped), largely its HTML entity table. highlight.js core is 22 KB and `diff` 3.5 KB. Like the rest of the page, it is served from memory inside `qm.exe`.

### Decisions

1. **markdown-it over smaller parsers.** Its `html: false` escapes every tag, and its link check refuses `javascript:`, `vbscript:`, `file:` and non-image `data:`. `marked` is smaller but has neither: the page would have to rebuild both protections itself. Safety was worth the bytes. Linkify and typographer are off.
2. **No images in replies.** The `image` rule is disabled, so a reply can never make the page fetch anything. `![alt](url)` shows as "!" and a link to the image. Every link gets `target="_blank" rel="noopener noreferrer"`, so the app's window never navigates away from the page.
3. **Lazy languages are real chunks,** not languages bundled and registered on demand: "loads only the languages that appear" is checked by the chunks the page requests. A block shows plain until its language arrives, then renders again (`languagesLoaded` signal). A fence naming a language not offered stays plain.
4. **`previous` is recorded, not only streamed.** A past session's write card shows the same diff as the live one. It costs at most one tool output cap of record per write, and the record is append-only, so recording it keeps the exchange a pure function of the record. It is read at `tool_execution_start`, which comes before the permission check, so the prompt and the card agree.
5. **The cap counts characters,** like the tool output cap does.
6. **An edit's diff is `oldText` to `newText`,** not the whole file: the call names only those, and reading the file for context would be a second copy of it in the record. So the edit diff has no line numbers.
7. **Results go inside their call's card.** The permission line between them stays in the log's order. The `.result` details keeps its class and summary words, so ticket 07's tests read it unchanged.
8. **Cards start open.** Collapsing one is the developer's choice. A card for `read`, `grep`, `find` and `ls` is just its heading and the folded full output.
9. **Shell output** is cut to 20 lines in the card, with CRLF made LF. The full output keeps the text exactly as the model got it.
10. **`grep`/`find`/`ls` cards** read ticket 03's parameters: `pattern`, `path`, `glob`.
11. **The UI's `PreviousContent` type** repeats `src/tools/previous.ts`. `ui/` cannot import `src/`, which uses Node types.
