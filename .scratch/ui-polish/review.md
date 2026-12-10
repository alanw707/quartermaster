# UI review: the `qm serve` page (impeccable polish / audit / critique)

Reviewed 2026-12-10 with the impeccable skill (4.13.1, `polish`, `audit` and the
`critique` rubric; Operate mode: an app UI where the person is in a task). The
skill's engine launcher was not run (it downloads a binary), so this pass read
the playbooks directly and judged screenshots by eye; there was no detector scan.

Screenshots: `before/` and `after/`, each in `light-*` and `dark-*`, made by
`shoot.ts` (it seeds a sandbox home through the tests' fake provider, then walks
every view at 1440×900). Rerun with:

    bun run .scratch/ui-polish/shoot.ts .scratch/ui-polish/after

| # | View | Shot |
|---|---|---|
| 01 | Sessions list (home) | `*-01-sessions.png` |
| 02 | Past session: header, cost, requests, exchange | `*-02-past-session.png` |
| 03–06 | Drawer: Cost, Context, Inspector, Handoff | `*-03…06-drawer-*.png` |
| 07 | New session | `*-07-new-session.png` |
| 08 | Live session, idle; then Tab focus | `*-08-live-idle.png`, `*-08b-live-focus.png` |
| 09 | Permission prompt | `*-09-permission-prompt.png` |
| 10 | Queue chips (steer + follow-up) | `*-10-queue-chips.png` |
| 11–13 | Extension dialogs: confirm, select, input; toast | `*-11…13-dialog-*.png` |
| 14 | Live session after the dialogs | `*-14-live-after-dialogs.png` |
| 15 | Settings | `*-15-settings.png` |
| 16 | Providers | `*-16-providers.png` |
| 17 | Suggestions | `*-17-suggestions.png` |

## Overall

The page is honest and complete, but it is the browser's defaults with a few
coloured borders: default grey buttons all of one weight, underlined links as
navigation, `#777` muted text, hard-coded hues repeated across the sheet, and
default link colours in dark mode. Nothing marks the primary action or the one
thing that needs the person now (a permission prompt). The fix is a small token
system and consistent controls, not a new look: Operate surfaces earn trust
through familiarity, so the structure stays.

## Findings, by priority

P1 blocks or misleads; P2 costs time on every use; P3 is polish.
"Safe" means styling only (done in this pass); "Ask" changes layout, copy or
markup and waits for a decision.

### P1

1. **A waiting permission prompt looks like a log line.** (Live, `09`.) It is
   grey monospace in a grey-bordered `.item.meta`, the same as "turn 1 tokens…"
   lines, and its Allow / Deny / Always allow are three identical default
   buttons. It is the only thing on the page that blocks the turn.
   *Safe:* warn-tinted panel and border, Allow as the primary button.
   **Done.**
2. **The composer scrolls out of view in a live session.** (`11`, `14`.) Once
   the log is longer than the pane, Message and Send / Interrupt / End session
   are below the fold; after the dialogs only the log is visible, and the person
   has to scroll to type. *Ask:* make the composer sticky at the bottom of the
   pane (CSS `position: sticky` plus a scroll margin on log entries so the
   auto-scroll is not hidden under it). It changes how the live view behaves,
   so it waits.
3. **Muted text fails contrast.** `--muted: #777` is 4.48:1 on white and about
   4.1:1 on Edge's dark canvas, and it is used at 0.85em for statuses, "who"
   labels and dates. *Safe:* per-scheme muted tokens at ≥ 5:1. **Done.**
4. **Dark mode uses the browser's default link colours** (`#9e9eff`, visited
   purple) and default grey buttons, so links and the accent disagree.
   *Safe:* one accent token per scheme for links, selection and focus. **Done.**

### P2

5. **No primary action anywhere.** Send, Start, Yes, Load, Set, Log in all look
   like End session and Deny. *Safe:* themed buttons with hover, active,
   disabled and focus states; submit buttons and the first answer of a prompt
   or dialog are primary. **Done** (CSS selectors only, no new classes).
6. **Focus is the browser default** (a thin black outline, near invisible on
   dark), and inconsistent between buttons, selects and the tab bar.
   *Safe:* one `:focus-visible` ring from the accent. **Done.**
7. **Hard-coded colours.** `#3b82f6`, `#10b981`, `#a855f7`, `#8882` appear in
   many rules. *Safe:* `--accent`, `--ok`, `--tool`, `--surface` tokens,
   values unchanged in light mode. **Done.**
8. **The sessions table runs off the right edge.** (`01`.) The folder column is
   `nowrap`, so a temp-folder path pushes a horizontal scroll on the whole view.
   *Safe:* the table takes the view's width and the folder cell wraps, so the
   whole path stays readable. **Done.** (With the drawer open the view is
   narrower than the table's other columns, and it still scrolls.)
9. **Header navigation reads as one run-on link** ("New session Suggestions")
   and duplicates the sidebar's "+ New". *Safe:* spacing and link styling.
   **Done.** *Ask:* whether "New session" belongs in the header at all.
10. **Every sidebar entry reads "claude-sonnet-4-5".** With several sessions on
    one model the list is a column of identical names; the session id, folder
    and first message are only in a tooltip. *Ask:* show the first message or
    the id's suffix as the entry's label (markup in `sidebar.tsx`).
11. **The drawer toggle is labelled "Drawer".** Jargon for the person: it holds
    Cost, Context, Inspector and Handoff. *Ask:* rename ("Details", or
    "Analysis" to match its `aria-label` "Session analysis").
12. **A past session buries its Exchange.** (`02`.) Cost, Reprice, Context
    usage and Requests come first; the conversation starts below the fold, and
    with the drawer open Cost and Requests show twice. *Ask:* put the Exchange
    first, or leave cost and requests to the drawer. Structural; touches the
    session view, so after tickets 03 and 11 land.

### P3

13. **Mixed type in the Exchange.** The person's messages are monospace `<pre>`,
    the model's replies proportional. *Safe:* user messages in the UI font,
    whitespace kept. **Done.**
14. **Spacing rhythm.** Exchange items are tight against each other, facts
    lines are spaced as paragraphs, headings sit closer to what precedes them
    than to what follows. *Safe:* item padding and radius, heading margins.
    **Done.**
15. **Dialog select options are buttons of ragged widths.** (`12`.) *Safe:*
    full-width options; the modal gets a softer, offset shadow. **Done.**
16. **Form controls vary in height and border** (Settings, New session,
    Providers). *Safe:* one control style for inputs, selects and textareas.
    **Done.** Settings keeps its structure (ticket 11 adds tabs).
17. **Tabs and drawer tabs.** Selected tab uses `#8882`; the close × is tiny.
    *Safe:* surface token, accent underline, a larger hit area. **Done.**
18. **Queue chips** are fine; they take the new tokens. The follow-up's dashed
    border is kept as its distinction.
19. **Context drawer's "Largest parts" table** squeezes the excerpt column to a
    few characters inside the drawer. *Ask/later:* that table wants a wrapping
    layout in the drawer; left alone here.

## Seen while reviewing, outside this pass

- **A held reply splits in two.** (`11`, `14`.) When a steer is queued while
  the model's last chunk is held, the live log shows "Written. Working on the
  rest" and "now." as two separate "model" items. State logic in
  `ui/state/sessions.ts`; not touched here (tickets 03/08 are in that file).
- **"waiting for permission" during an extension dialog.** (`11`–`13`.) The
  sidebar and tab say the session waits for permission while it waits for a
  dialog's answer. Copy in `statusWords` (`ui/state/session-list.ts`).
- **The toast does not go away by itself.** (`14`.) "Three questions follow."
  stays until clicked. Probably intended; worth a timeout for `info`.
- **New session's Model select is empty until a provider is chosen**, with no
  hint. A disabled "choose a provider first" option would say why.
