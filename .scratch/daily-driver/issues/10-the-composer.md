# 10: The composer

**What to build:** A multi-line composer:
- Enter sends, and Shift+Enter adds a new line.
- `@` completes file paths in the session's folder from a `qm serve` route. The mention is sent as the path text.
- ↑ in an empty composer walks back through this session's earlier messages.
- `/` opens slash-command completion: `/handoff` and `/end` now, with milestone five adding more.

**Blocked by:** 08

**Status:** done

**Covers stories:** 39–42

- [x] `GET /api/sessions/:id/files?prefix=` returns up to 50 matching paths, respecting `.gitignore` (the matcher from ticket 03 if it has landed, else a simple one replaced later).
- [x] Completion menus work by keyboard alone: ↑/↓, Tab or Enter to pick, Esc to close.
- [x] Slash commands come from one list the core serves, so milestone five's commands appear without page changes.
- [x] While a turn runs, the composer stays editable, but Send waits; steering is milestone five.
- [x] Playwright tests:
  - Shift+Enter makes a new line;
  - `@` completion;
  - ↑ history;
  - `/handoff` from the composer drafting a Handoff.

## Comments

**2026-12-09, done.** New: `test/serve-composer.test.ts` (4 tests over HTTP) and `test/ui-composer.test.ts` (4 Playwright tests: Enter/Shift+Enter and Send waiting while a turn runs; `@` completion by keyboard; ↑/↓ history, surviving a tab switch; `/handoff` drafting a Handoff, with the core's list and an unknown command refused). `bun run test:ui` now runs all three page files. `test/ui.test.ts` and `test/ui-layout.test.ts` pass unchanged: the textarea is still labelled "Message" and the four buttons are as they were.

### What was built, where

**Core (`qm serve`).** `src/serve/composer-api.ts`, registered in `server.ts` after the Handoff routes. All under the existing token and Host/Origin checks; all 404 for a session this core does not run.

- `GET /api/sessions/:id/files?prefix=` → `{ files: string[] }`: at most 50 paths in the session's folder (`live.cwd`), relative, with `/`, folders ending in `/`. It walks with ticket 03's `walkFolder` (`src/tools/walk.ts`), so `.gitignore` rules (nested, `!`, anchored) apply, `.git` is skipped, and links leading out are never followed. Matching (`matchingFiles`): case ignored, `\` read as `/`, a leading `./` dropped; paths whose start matches the prefix first, then those whose last name starts with it, then those holding it anywhere; within each, shallower first, then path order. So an empty prefix gives the folder's own entries first. The walk stops after 20,000 entries, so a huge folder answers quickly.
- `GET /api/sessions/:id/commands` → `{ commands: SlashCommand[] }`, where `SlashCommand` is `{ name, description, argument?, startsTurn, whileBusy }`. Now `handoff` (`startsTurn: true`, `whileBusy: false`) and `end` (`startsTurn: false`, `whileBusy: true`).
- `POST /api/sessions/:id/commands/:name` `{ argument? }` → what the command's own route answers: `/handoff` → 202 `{ handoff: "drafting" }` (it calls `live.requestHandoff()`, as `POST /api/sessions/:id/handoff` does), `/end` → 200 `{ id, reason: "user_exit" }` (as `POST /end`). 404 unknown command, 409 for a command that is not `whileBusy` while a turn runs (and for the core's own `SessionEnded`/`TurnRunning`), 400 for an argument to a command that takes none (`argument` absent).

`COMMANDS` in `composer-api.ts` is the one list: a command is its `SlashCommand` fields plus `run(live, argument)`. Milestone five adds entries there (and, since the route is per session, can add a project's templates or skills by session), and the page offers and runs them unchanged.

**Page (`ui/`).**

- `components/composer.tsx`: `Composer`, moved out of `views/live.tsx` (which now imports it; `Log`/`Entry` untouched, for ticket 09). The menu is `<ul id="completions" role="listbox" aria-label="Files"|"Commands">` of `role="option"` items with `aria-selected`; the textarea carries `aria-autocomplete`, `aria-controls`, `aria-activedescendant`.
- `state/composer.ts`: no JSX. `SlashCommand` (the page's copy of the type), `commandIn(text)`, `completingAt(text, caret)`, `commandChoices`, `fileChoices`.
- `state/sessions.ts`, on `LiveSession`: `history` (the developer's messages, seeded from the record's `user` items not written by Quartermaster, then each message or command sent), `historyAt` (the walk's place), `commands` and `loadCommands()` (fetched once per session), `files(prefix, signal)`, `submit()` (what Enter and Send do), `runCommand(command, argument?)`. `send()` now also adds to `history`.
- `style.css`: the menu, and the composer's textarea at full width.

### Behaviour

- **Enter** sends (or runs a command); **Shift+Enter** is a new line. Enter during IME composition is left to the IME.
- **Menus.** `@` after the start or a space opens the file menu, asked again as each key is typed (an older answer is dropped, the lookup before it aborted). `/` with the text so far being `/name` opens the command menu, from the list loaded once. ↑/↓ move the choice (wrapping), Tab or Enter pick it, Esc closes; a click picks too. Leaving the textarea closes the menu. Picking a folder puts `@folder/` and goes on to its entries; a file puts `@path ` and closes. Enter on a choice that is already written whole (`/end` typed out) runs it instead of picking it again.
- **History.** ↑ with the composer empty shows the newest message; further ↑ older ones; ↓ newer, and past the newest the composer is empty again. ↑/↓ move between messages only from the first/last line of the shown message, so a message of several lines can still be moved through, and only while the text is the history's own: text being written is never replaced. The place is on the session, so it survives a tab switch.
- **While a turn runs** the textarea stays editable; Send is disabled and Enter leaves the text where it is (no queueing; steering and follow-ups are milestone five). A command with `whileBusy` (`/end`) still runs.

### Decisions

- **The mention is sent as written, `@` included** (`look at @src/app.ts`). "Sent as the path text" is read as: the path's text, not the file's contents, goes in the message. Keeping the `@` makes what is sent exactly what the developer sees, lets a folder go on completing, and reads clearly to the model as a path.
- **Commands are run by the core, not mapped by the page.** The list says how the page should treat each (`startsTurn`: show a turn running at once, as Hand off does, and stop if refused; `whileBusy`). So a new command needs no page change, and `/handoff` goes through `live.requestHandoff()` exactly as the button's route does; the Playwright test checks the same drafting events, panel and two provider requests as the button's test.
- **The command list is per session** (`/api/sessions/:id/commands`), still one list in the core: milestone five's prompt templates and skills come from a project's folder, so they will differ by session.
- **`/word` naming no command is refused, not sent**: the problem line names the commands there are, and the text stays. Text starting with `/` that is not `/word` then a space or the end (`/usr/bin is gone`) is sent as a message.
- **Completion ignores `search.gitignore`**: `.gitignore` is always respected, as the ticket asks; the setting is about the model's search tools.
- **Menu state is the component's**, not the session's: switching tabs closes an open menu, as Esc would. The draft, history and its place are on the session.
- **History is per session and in the page**: messages from before the page opened come from the record; a continued session's new `LiveSession` reads them again from its record.
