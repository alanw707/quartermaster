# Design critique: the chat panel (0.4.5)

Screenshots: `before/current-dark-*.png` (seeded by `shoot.ts`: three turns, a wide table, end, continue, model switch, a running turn).

## Overall impression
Calm and readable already: one accent, quiet tool lines, folded turns. What keeps it from feeling minimal and modern is **chrome that repeats on every message** (a coloured rail plus a "you"/"model" label on each item), a **header that reads like a log line** (three lines of facts above the conversation), and a **composer that looks like a form** (a bare textarea with a row of controls under it). Wide tables are squeezed into a 72ch text column and wrap into tall, ragged cells.

## Usability
| Finding | Severity | Recommendation |
|---|---|---|
| Wide markdown tables are held to the 72ch text measure, so a three-column table wraps every cell into 6–8 lines. | 🔴 | Let tables use the full column width, scroll sideways inside their own box when still too wide, give cells a sensible minimum width, keep short columns on one line. |
| Every message carries a label ("you", "model") and a coloured 3px rail. Speaker is already clear from position and from the turn shape. | 🟡 | Drop the per-message label visually (keep it for screen readers) and tell speakers apart by shape: the developer's message as a soft block, the reply as plain text. |
| The header spends three lines (provider/model/folder, the yolo warning, extensions) before the conversation starts. | 🟡 | One quiet facts line; yolo as a small amber chip; extensions folded into that line. |
| The composer: textarea, then a row of model menu, hints and three buttons. Reads as a form, not a message box. | 🟡 | One rounded container: borderless textarea on top, model menu, hints and buttons inside its foot. |
| "Interrupt" shows while the session is idle. | 🟢 | Out of scope for the look; noted. |

## Visual hierarchy
- **Eye goes first to**: the green rail of the reply and the table's bold text. Right: the reply is the content.
- **Reading flow**: interrupted by labels and rails every few lines; meta lines ("session ended", "Switched to…") use the same rail as messages, so they read as messages.
- **Emphasis**: "CONTINUED" in uppercase shouts louder than the session end it follows.

## Consistency
| Element | Issue | Recommendation |
|---|---|---|
| Rails | Messages 3px, meta lines 2px, tool cards 2px, all the same grey for non-messages | Remove rails from messages; meta lines centred or plain, without rails |
| Gaps | Turn gap (16px) barely larger than the gap inside a turn (8px) | Larger gap between turns (32px), tighter inside |
| Column | Text 72ch, tables 72ch, composer 60rem, log 60rem: four widths | One centred column for log and composer |

## Accessibility
- Contrast: muted text (#a0a6b0 on #15171a) passes AA; keep it.
- Labels: hiding "you"/"model" visually must keep them in the accessibility tree.
- Targets: composer buttons are 32px tall; keep them.

## What works well
- Folded turns ("Worked for 1s · 3 tool calls") already keep the middle quiet.
- Typography tokens and the 4px spacing scale make a restyle cheap.
- Tool lines in mono, small and muted, are the right weight.

## Priority recommendations
1. **Tables that fit** — the one real readability bug.
2. **Shape over chrome** — speakers told apart by shape, not by labels and rails.
3. **One column, one composer box** — log and composer share a centred width; the composer becomes a single rounded surface.
