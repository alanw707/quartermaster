# Spec: Calm Exchange (milestone six)

Written 2026-12-11 from the roadmap's milestone six (`.scratch/roadmap.md`), the three grilling rounds of the same day, and the research in `research-harnesses.md`. The code it changes, read the same day: `ui/views/live.tsx`, `ui/components/{turns,tool-card,exchange,task-list,composer}.tsx`, `ui/style.css`, `src/cost.ts` (`UsageMeter`), `src/runner.ts`.

## Problem

In a live session you chase the model's message. Today:

- **The whole view scrolls.** `#view` scrolls the session header, the Exchange and the composer together. The composer is `position: sticky` inside that scroll, and the header scrolls away.
- **The view follows the bottom.** `Log` in `live.tsx` pins the view to the end while it is within 80 px of it (`FOLLOW_WITHIN`). A reply that streams in pushes what you are reading up and out of view, and every tool card that lands moves it again.
- **Tool cards open themselves.** `ToolCard` renders `<details open>`, so every running-turn card shows its command, diff or arguments in full, up to 20 lines of output, and its full output a click away. Each card that arrives can push the reply down by hundreds of pixels.
- **Exploration is noisy.** Ten reads and searches in a row are ten cards. A search that found nothing (exit code 1) is shown red, as a failure.
- **The Working line is in the Exchange**, at the end of the running turn (`Ticker` in `turns.tsx`), so it is off screen whenever you read back. It says only time and what the turn waits on; tokens and context appear only when the turn ends (`turn_usage`).
- **The Task List is pinned** above the composer, taking up to 9.5 rem of the footer, even after every task is done.
- **Long sessions get slower.** Every entry, open card and diff is in the DOM and laid out.

## Solution

Only the Exchange scrolls; the header and a footer (Task List, Working Line, composer) stay put. When you send a message it moves to the top of the Exchange once, and the reply grows beneath it without the view moving again; a "Jump to latest" button appears when there is more below. Tool cards are one line, with a small fixed-height live box for a running command; Ctrl+O shows or hides every card's details. Consecutive reads, lists and searches fold into one "Explored" row. The Working Line moves to the footer and adds the turn's tokens and a context meter. The Task List is no longer pinned: each `tasks` card says how far along it is. A test holds the app to a performance budget. Then every view is critiqued with the impeccable skill and the high-rated findings are fixed.

The past-session view (`session.tsx`) shares the cards, the grouping and Ctrl+O, since it renders the same `ToolCard` and `Turns`; its own page scroll is unchanged.

## User stories

1. As a developer, I read the model's reply where it lands, and new output never moves what I am reading.
2. As a developer, after I send a message I see my message at the top and the reply growing under it, without scrolling.
3. As a developer, when output has gone past the bottom edge, a button tells me so and takes me there in one click.
4. As a developer, when I scroll up to read back, I stay there until I choose to go down.
5. As a developer, the session's name, model and folder stay visible in one line at the top.
6. As a developer, the composer and what the turn is doing are always on screen, wherever I have scrolled.
7. As a developer, each tool call takes one line: the tool, what it worked on, and its outcome ("exit 0", "+3 -1", "12 lines", "error").
8. As a developer, while a command runs I see its latest lines in a small box that does not grow, and the box goes when it ends.
9. As a developer, every card starts closed; a call that failed is marked red with its status, and I open it to see why.
10. As a developer, I press Ctrl+O to show every card's details and again to hide them, and a click still opens one card.
11. As a developer, a run of reads, lists and searches shows as one "Explored" row naming what was looked at, and I can open it to see each call.
12. As a developer, a search that found nothing is shown dimmed, not as a failure.
13. As a developer, I see how long the turn has run, what it waits on, how many tokens it has used so far and how full the context is, updating as it runs.
14. As a developer, I click the context meter to open its breakdown in the drawer.
15. As a developer, no Task List takes room above the composer; each `tasks` card's line says how far along the list is and what is being worked on, and opens to the list.
16. As a developer, a session with 2,000 entries opens in under a second, scrolls smoothly, and my typing never lags while output streams.
17. As a developer, every other view (sidebar, session list, Inspector, settings, providers, suggestions, prompts and dialogs) has been critiqued and its serious problems fixed.

## Implementation decisions

### 1. Layout: only the Exchange scrolls

- The live view becomes a three-row column filling `#view`: **head** (fixed height), **Exchange** (`#live`, `flex: 1; overflow-y: auto`), **footer** (Task List, Working Line, composer). `#view` gets a class (`live-layout`) in this view that turns off its own scroll and padding; every other view keeps scrolling `#view` as today.
- **Head, one line:** `Session <id> · <model> · <folder>`, the folder shortened from the left. Hand off and End session stay at its right. Everything else `StartFacts` shows today (project files, permission level, extensions, yolo) moves behind a "Details" toggle in the head. The yolo warning stays visible on the line (it must be said loudly, ui-layout test "a session's header shows… yolo is offered, said loudly").
- The footer's height is its content's; the composer's textarea keeps its own maximum. The Exchange's height is what is left.
- The handoff panel, the continue offer and the toasts keep their places: the continue offer and the Handoff panel sit in the footer where the composer was; toasts stay floating.

### 2. One movement per message

- `Log`'s follow-the-bottom logic (`FOLLOW_WITHIN`, the `ResizeObserver` that pins `scrollTop`) is removed.
- **On send** (a developer message added to the Exchange by this page: Send, Steer, Follow-up delivered as a new turn), the Exchange scrolls once so that message's top is at the Exchange's top (`scrollIntoView({ block: "start" })` on the new turn's first row). Nothing scrolls it again until the developer does.
- So that the newest message can reach the top, the Exchange ends with a spacer as tall as the Exchange's visible height minus one line. The spacer is only there while the last turn is shorter than the view; it never leaves blank space above content.
- `overflow-anchor: none` on the Exchange, so the browser's scroll anchoring does not move the view when content above changes height (a card folding, a turn collapsing at its end).
- **When a turn ends** and `Turns` folds it (`FinishedTurn`), the view does not move: the fold happens above the reading position only if the developer has scrolled down past it, and in that case the scroll position is corrected by the height removed, so what is on screen stays on screen.
- **Jump to latest:** a button floating at the bottom of the Exchange, shown while the end of the content is more than one line below the visible area. Clicking it scrolls to the end once (smooth, under 300 ms); it does not start following. While a turn runs it says "Jump to latest · running".
- **Opening a session** (a tab opened, a session reopened, continued or recovered) shows its end: the last turn's first row at the top if that turn fits, else the end. **Switching tabs** keeps each tab's scroll position (each tab's Exchange is its own element, kept while the tab is open, as the stream is today).

### 3. Tool cards are one line

- `ToolCard` renders closed by default. Its summary is one line, fixed height, never wrapping, and says what the call did: a verb (Ran, Read, Edited, Created, Wrote, Searched, Looked for, Listed, Plan; Running, Reading… while it has no result; a tool without a verb is named as it is), the subject (ellipsis when long; the full text in its `title`), and the status: `exit N`, `+3 -1`, `N lines`, `no matches`, `error`, `running`, `not run yet`.
- **A command is described, not quoted:** the line names the first statement that does the work, without setup (variable assignments, `cd`, `exit`), echoes or redirections, and adds `+N more` for the statements after it (`describeCommand` in `ui/format.ts`). The whole command is on hover and inside the card.
- **The card's body renders only while open.** A closed card renders its summary alone; the diff, the command, the output and `FullOutput` are not in the DOM. (Preact: an `open` state, set from `onToggle`.)
- **Running shell:** under the summary, outside the closed details, a box of exactly 5 lines' height (`height: calc(5 * 1lh)`, `overflow: hidden`), showing the last 5 lines of `live`. It is removed when the result arrives. The 20-line live view of 0.4.3 moves inside the opened card.
- **Everything starts closed, a failed call too** (changed 2026-12-11 after the developer's review): a failure is `isError`, or a shell exit code other than 0 that is not a dimmed search (below). It is marked red with its status (`exit 2`, `error`) and opened by a click.
- A card's height while closed is one line, whatever its state, so a card changing state never moves the cards under it. The running box is the one exception: its fixed height comes and goes once.

### 4. Ctrl+O

- One signal per session view: `detailsShown: boolean`, default false. Ctrl+O (⌘+O on a Mac) toggles it from anywhere in the live or past-session view, the composer included; the browser's Open File is prevented.
- Toggling sets every card in the view to the new state, failed cards included. A click on one card changes that card only, until the next Ctrl+O.
- Ctrl+O acts on tool cards and Explored rows; the "Worked for 41s" folds of finished turns keep their own click (opening all of them at once would put the whole session's work back on screen).
- A footer hint: `Ctrl+O details`, beside the composer's other key hints.
- **Focus view** (prompt, one summary line of the work, the answer) is not built; it is the first thing to add if the 30-minute session test still has you scrolling past tool work.

### 5. Exploration grouped

- **What groups:** two or more consecutive `read`, `ls`, `find` or `grep` calls of the same turn, with nothing between them but their results and their read-only permission decisions (which render nothing). Anything else (a reply, a write, a shell call, a warning, a prompt) ends the group.
- A pure function in `turns.tsx`, `groupExploration(rows: Row[]): Row[]`, replaces each such run with one row. `Row` gains `toolName?: string` and `subject?: string`, set where rows are made (`rowOf` in `live.tsx`, `itemRow` in `exchange.tsx`).
- The row reads `Explored: a.ts, b.ts, /pattern/ in src` (subjects in order, the line cut with "and N more"), with a status: `running` while any call in it runs, else the number of calls. Opening it shows each call's card, closed.
- A group still forming in the running turn grows in place: one row, its text changing, never a new card per call.
- **Dimmed, not failed:** a `grep` tool result of "No matches…" (`details.matches === 0`), and a `shell` call whose exit code is 1, whose output is empty, and whose command starts with `grep`, `rg`, `findstr`, `Select-String` or `git grep`. Dimmed: muted colour, status `no matches`, not opened, not red. Any other exit code other than 0 is a failure as now.

### 6. The Working Line in the footer

- `Ticker` leaves the Exchange. The Working Line sits in the footer above the composer while the session is busy: `Working 3m 12s · running shell for 42s · 18.4k tokens · context 41%`.
- **Tokens:** the turn's tokens so far: input, output and cache tokens of every response the turn has received, plus a local count of the response streaming now. A local count is marked with `~` until its response's usage arrives.
- **Context:** the last response's context tokens over the context limit, as the meter computes (`UsageMeter` context, the same figure as the drawer's Context tab). Unknown limit: `context 72.1k` without a percentage. Shown as a short bar plus the percentage; at 80% and over it takes the warning colour. Clicking it opens the drawer on its Context tab.
- **Core change, the one this milestone makes:** the core reports usage only at the end of a turn today (`turn_usage`). The runner adds an event, `usage_progress { turn: Tokens; context: { tokens: number; limit: number | null; countedLocally?: boolean } }`, emitted after `UsageMeter` has read each completed response. It is **not recorded**: the record's `turn_usage` stays the single source of what a turn used (ADR-0003 holds, since nothing sent to the model changes). `cli-output.ts` prints nothing for it, like `tool_output`.
- The streaming count between responses is the UI's: characters of `text_delta`, `thinking_delta` and tool-call arguments received since the last `usage_progress`, through the same local estimate the core uses (`countTokensLocally`).
- With no turn running, the line shows the last turn's figures, dimmed: `Last turn 41s · 18.4k tokens · context 41%`.

### 7. The Task List is not pinned

Changed after the developer's review of a running session (2026-12-11): the pinned list is removed outright, not only when done. Landed early, with the first part of section 3, in pull request 16.

- `PinnedTasks` is gone from the composer.
- Each `tasks` card's line reads `1 of 2 done · <the task in progress>`; opened, it shows the list as the call set it.

### 8. Performance budget

- **Budget:** a live session whose record has 2,000 entries (a mix: 200 turns, each a message, thinking, 6 tool calls with results, a reply, usage) opens to its first paint of the last turn in under 1 s; a programmatic scroll from top to bottom has no frame over 50 ms; a keypress in the composer paints within 50 ms while the fake provider streams 100 deltas a second.
- **Means, in order; stop when the budget is met:**
  1. Closed cards render no body (section 3).
  2. `content-visibility: auto; contain-intrinsic-size: auto 4rem` on each `.turn`, so the browser skips laying out turns off screen.
  3. Folded turns render their work only when opened (`FinishedTurn`'s `worked-items` built on first open).
  4. Only if 1–3 miss: virtualise the turn list.
- **Typing:** the composer's state does not live in a signal read by the Exchange, so a keypress re-renders the composer only.
- The budget is a test (below), run in CI with the thresholds doubled there (CI machines are slower; the local thresholds are the ones that count).

### 9. Critique of every view

- The impeccable skill, installed by the developer, critiques each view in turn. First the views this milestone does not rebuild, while the Exchange is being rebuilt: sidebar, session list, Inspector, context and reprice, settings (both pages), providers, suggestions, the new-session form, permission prompts, dialogs and toasts. Then the new live view, once slices 1–7 have landed.
- Each critique is saved to `.scratch/calm-exchange/critique/<view>.md` as a ranked list (rank, rating, what, where, estimated effort).
- Fixed in this milestone: every item rated high, and every item estimated under an hour. The rest is added to the roadmap's Later, rank kept.

### 10. What was adopted from other harnesses, and its measurement

Each adopted idea has a measurement, recorded in `.scratch/calm-exchange/measurements.md` before and after:

| Idea | From | Measured by |
|---|---|---|
| One movement per message, Jump to latest | Claude Code fullscreen | Manual scrolls in the 30-minute session (below) |
| One-line cards, live box, failed opens | Claude Code, Codex | Pixel height of a running turn's work on a recorded session |
| Explored row | Codex, opencode | Rows rendered per turn on a recorded session |
| Ctrl+O for all details | pi, Gemini CLI, Claude Code | (none needed: it adds no rows) |
| Live tokens and context % in the footer | Claude Code, Codex, pi, Gemini CLI | Time to answer "how full is the context?" goes from a drawer open to zero |

**The 30-minute session:** a real session of the developer's, 30 minutes or more, of ordinary work in this repository. The page counts the developer's own scrolls of the Exchange (wheel, keys, scrollbar drags; not Jump to latest, not the scroll on send) and splits them: up (reading back) and down (chasing). A development-only readout (`window.qmScrolls`) gives the counts. The milestone's first criterion is met when "down" is 0 apart from the Jump to latest button.

### Not decisions here

- No ADR: the scroll model, the cards and the Working Line can each be undone without touching the record. `usage_progress` is unrecorded, so ADR-0003 is untouched.
- The glossary gains **Working Line**.

## Testing decisions

- **A good test here** drives the real page in Edge through Playwright against `qm serve` with the fake provider (`test/harness.ts`, `test/fake-provider.ts`), and asserts what the developer sees: element positions (`getBoundingClientRect` relative to the Exchange), what is in the DOM, the text of the Working Line. No test reads component state.
- **Pure functions get unit tests:** `groupExploration` (what groups, what ends a group, a group still forming), the dimmed-search rule, the Task List's visibility rule, and the Working Line's text from a `usage_progress` plus a local count.
- **Core:** a runner test that `usage_progress` is emitted once per response, carries the meter's figures, and is not written to the record (prior art: `test/runner-events.test.ts`, the `tool_output` tests in `test/shell-wait.test.ts`).
- **UI, new file `test/ui-calm-exchange.test.ts`:**
  - only the Exchange scrolls: the head and the composer keep their screen positions while the Exchange scrolls;
  - on send, the message's top is at the Exchange's top, and stays there while 50 lines stream in under it;
  - a developer scrolled up stays at the same `scrollTop` while output arrives;
  - Jump to latest appears when content passes the bottom edge, and takes the view there;
  - a closed card has no body in the DOM; a running shell shows a 5-line box that is gone after the result; a failed call is open;
  - Ctrl+O opens every card and closes them again; a click opens one;
  - three reads and a grep make one Explored row; a write after them starts a new row; a grep with no matches is dimmed;
  - (the Task List: covered by `test/ui-tasks.test.ts`, pull request 16).
- **Replaced:** `test/ui-live-scroll.test.ts` tests the follow-the-bottom behaviour this milestone removes; its tests are rewritten for the new model, keeping the ones still true (the running card's live output, the double-pressed permission answer).
- **Changed:** `test/ui-layout.test.ts` header tests (start facts now behind Details). `test/ui-tasks.test.ts` and `test/ui-rendering.test.ts` were changed in pull request 16.
- **Performance:** `test/ui-performance.test.ts` builds a 2,000-entry record with a fixture writer (no model calls), opens it, and measures the three budget figures with `performance.now()` and `requestAnimationFrame` in the page. Thresholds from section 8.

## Slices, in order

Each is one pull request, landing on main and usable alone.

1. **Only the Exchange scrolls.** Layout, one-line head with Details, fixed footer.
2. **One movement per message.** Scroll on send, spacer, no follow, Jump to latest, tab and reopen positions.
3. **One-line cards.** Closed by default, lazy bodies, the 5-line running box, failed opens.
4. **Ctrl+O.**
5. **Explored rows and dimmed searches.**
6. **The Task List is not pinned.** Done early, in pull request 16, with one-line cards and the 3-line running box from slice 3; slice 3 still has lazy bodies.
7. **The Working Line in the footer.** `usage_progress` in the core, the line, the meter.
8. **Performance budget.** The test, then the means until it passes.
9. **Critique, part one** (views not rebuilt). Can start alongside slice 1; it touches other files.
10. **Critique, part two** (the new live view), after 1–7.
11. **The 30-minute session and the measurements.**

## Out of scope

- Focus view (section 4 says when it comes in).
- List virtualisation, unless the budget needs it.
- Anything that changes what is sent to the model: milestone seven, Lean context.
- The past-session view's page layout (it keeps scrolling as a page).
- A terminal interface.
