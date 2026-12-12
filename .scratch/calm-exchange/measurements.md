# Calm Exchange: measurements

Spec section 10. Each adopted idea, and how it is measured. Figures from the
developer's machine (Windows 11, Edge through Playwright), 2026-12-12.

## Performance budget (section 8), `test/ui-performance.test.ts`

A live session of 200 turns, 2,000+ Exchange entries (each turn a message,
thinking, six tool calls with results, a reply, usage).

| Figure | Budget | Before means 1 (0.4.8: every card's body in the DOM) | After means 1 (closed cards render no body) |
|---|---|---|---|
| Open to the last turn painted | < 1 s | 1,611 ms | 714–824 ms |
| Worst frame, scrolling top to bottom | < 50 ms | 222 ms | 28–35 ms |
| Keypress to paint while 100 deltas/s stream | < 50 ms | not measured | 12–13 ms |

The "before" column was measured on this branch before the lazy card bodies
landed (the slow first fixture, a session built turn by turn), so it also
includes the old open-by-default details rendering.

Means 2 (`content-visibility: auto` on turns) brought the open to ~720 ms, but
the browser then estimates the size of turns it skips, and the Exchange's own
measurements (the spacer, Jump to latest, the scroll on send) read through
them. Not adopted: the budget is met without it (spec: "stop when the budget is
met"). Means 3 (building a folded turn's work on first open) is not needed
either. Virtualisation is not needed.

## Folded history and desktop packaging

The 200-turn fixture retained a height of 40,084 pixels. Opening older work on demand reduced the initial tool cards from 800 to eight, and DOM elements from 9,405 to 2,871. Expanding an older turn and folding it again preserves the selected diff.

On the extracted `33f7a2e` build, five isolated runs opened the 2,000-entry session in 582, 506, 511, 516 and 383 ms. Each run’s slowest scroll frame measured 7 ms. Worst keypress-to-paint times were 12, 12, 13, 11 and 13 ms. All 25 checks passed.

## Adopted ideas

| Idea | From | Measured by | Result |
|---|---|---|---|
| One movement per message, Jump to latest | Claude Code fullscreen | Manual scrolls in the 30-minute session (`window.qmScrolls`, down only) | Pending: the developer's 30-minute session (slice 11) |
| One-line cards, live box, lazy bodies | Claude Code, Codex | Pixel height of a running turn's work; DOM size | A closed card is one 24 px line; its body is not in the DOM until opened |
| Explored row | Codex, opencode | Rows per turn | The fixture turn's 3 exploring calls are 1 row instead of 3 (6 tool rows → 4) |
| Ctrl+O for all details | pi, Gemini CLI, Claude Code | (none needed: it adds no rows) | |
| Live tokens and context % in the footer | Claude Code, Codex, pi, Gemini CLI | Time to answer "how full is the context?" | From a drawer open to zero: always in the footer, updated after each response |

## The 30-minute session (slice 11)

Not done here: it is a real session of the developer's. Open the console and
read `window.qmScrolls` after it: `down` should be 0 apart from Jump to latest.
