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

The file has three parts:
- **Pass 3, what was built from the critique**, comes first. Its shots are in `after-2/`.
- **Pass 2, the critique**, follows. It is the full impeccable critique the user asked for, covering fonts, spacing, the colour theme and where the controls sit.
- **Pass 1, safe polish**, is last. Those styling fixes were committed in `270fc37`.

---

# Pass 3: built (type, spacing, palette; control placement)

The user chose "Type, spacing, palette" and "Control placement", with the fonts "Segoe + Cascadia". The permission prompt rework and session titles were not chosen.

**Type, spacing, palette**, all in `ui/style.css`:
- **Fonts.** The UI font is Segoe UI Variable, falling back to Segoe UI and then system-ui. Code uses **Cascadia Mono**, self-hosted at `ui/fonts/CascadiaMono.woff2`: variable, v2407.24, OFL, licence alongside it. `src/serve/bundle-ui.ts` inlines it as a data URL, so the server and the compiled exe need no change.
- **Type and spacing scales** as tokens: a five-step type scale (`--text-xs` to `--text-xl`) and spacing `--s-1` to `--s-8`. Live status lines use the UI font; code, diffs and paths stay mono.
- **Palette.** Every token is a `light-dark()` pair with a cool neutral base and an indigo accent (`--accent`, `-soft`). Status colours have one meaning each:
  - running is green;
  - waiting is amber;
  - tool is violet;
  - bad is red.
  Syntax colours are per scheme, One Dark-like in dark. Dialogs sit on a raised surface with a scheme-aware backdrop.
- **Status dots** replace the coloured side bars on session rows and tabs. They are busy (pulsing, still under reduced-motion), waiting, idle, or ended (a ring).

**Control placement**, in markup:
- **Header bar removed.** The wordmark and a full-width **New session** button head the sidebar (`ui/components/sidebar.tsx`). This replaces both "New session" and "+ New".
- **Sidebar footer** is a vertical nav of links: Suggestions (moved from the header), Providers, Settings. The current view's link has `aria-current="page"`.
- **Tab bar.** Each tab has a status dot. "Drawer" is renamed **Details**.
- **Session header** (`ui/views/live.tsx`). **Hand off** and **End session** moved out of the composer to the right of the session's title. End session is styled as danger.
- **Composer** (`ui/components/composer.tsx`):
  - It is docked to the bottom of the view.
  - Its visible "Message" label is visually hidden.
  - Key hints sit left, buttons right: **Send** when idle; **Interrupt**, **Follow up** and **Steer** while a turn runs.
  - The hints are linked to the textarea with `aria-describedby`.
  - The Follow up and Steer buttons only call the existing `session.submit(true)` and `submit()` paths. `ui/state/sessions.ts` is untouched.

**Test selectors changed on purpose:**
- `ui-layout.test.ts`: button "Drawer" is now "Details".
- `ui-settings.test.ts` and `ui-providers.test.ts`: the sidebar footer's Settings and Providers are now links, not buttons.
- `ui-composer.test.ts`: while a turn runs, the test now expects a **Steer** button and no **Send**. Before, it expected a disabled Send.

**Left for later** (findings in the table below):
- Session titles in place of the model name (F4).
- The permission prompt rework: one diff, keys, collapse once answered (F3, F13, F31).
- An End-session confirm or undo (F5). It is now a red header button, but it still acts at once.
- Native `<dialog>` with `showModal()` (F28).
- Keyboard shortcuts such as Ctrl+N and Ctrl+J (F40).
- The status line above the composer.
- The Settings restructure, after ticket 11's tabs.

---

# Pass 2: critique

`⚠️ DEGRADED: detector not run.` The skill's engine binary is not approved for download, so Assessment B measured the rendered page in Edge in its place.

The method was dual-agent. Assessment A was a design review by an isolated sub-agent that read the rubric, the source and every screenshot. Assessment B was a separate sub-agent that measured 17 views at 1440×900 and 1024×768, in light and dark. Its script and raw JSON are outside the repo, in the session's scratch folder (`critique-b/`).

No PRODUCT.md or DESIGN.md exists, so the critique uses the product facts from the brief: a Windows coding-agent harness, used by developers who also run the `qm` CLI. The surface is in Operate mode.

The critique ran on the post-polish state. Since then, `milestone-5-extensible` has been merged in (commit `76123b9`, tickets 03 and 08).

## Design Health Score: 22/40, Acceptable

| # | Heuristic | Score | Key issue · next point |
|---|---|---|---|
| 1 | Visibility of system status | 2 | The composer scrolls off screen, there is no live turn status, and "running" and "idle" disagree. F1, F2, F41 |
| 2 | Match with the real world | 3 | Raw enum words such as "ended (user_exit)". F15, F17 |
| 3 | User control and freedom | 2 | End session takes one click with no undo, and the dialog has no focus trap. F5, F28 |
| 4 | Consistency and standards | 2 | Three tab idioms, live and past views render the same record differently, and the primary button is picked by position. F12, F21, F22, F23 |
| 5 | Error prevention | 2 | When a prompt arrives, Enter queues a steer instead of answering it. "Always allow" does not say its scope. F3, F31 |
| 6 | Recognition rather than recall | 2 | Every session reads "claude-sonnet-4-5", and the steer and follow-up keys are hidden. F4, F6 |
| 7 | Flexibility and efficiency | 2 | There are no app shortcuts, and a permission prompt cannot be answered from the keyboard. F3, F40 |
| 8 | Aesthetic and minimalist design | 2 | The diff is shown twice, cost and requests appear twice, and the session ID is the headline. F13, F14, F18 |
| 9 | Error recovery | 3 | Disabled controls give no reason. F30 |
| 10 | Help and documentation | 2 | No key hints, and the Handoff empty state is a dead end. F6, F30 |

## Design specificity verdict

**Generic.** If you swapped the copy, the layout and visual language would fit any internal admin tool: browser-default type, a stock blue, grey rules, coloured left bars and underlined links. The identity is not weak; it is absent.

Four things already belong to this product: the vocabulary (steer, follow-up, Handoff, yolo), the CLI bridge lines ("From a terminal: `qm login …`"), the `project` provenance chips and the amber permission block.

The strongest lever the product already owns is the terminal its users live in. That means Cascadia Mono, keyboard-first operation and density.

**About the detector.** The measurements in Assessment B match A's judgement on contrast, small text, monospace misuse, overflow and the off-screen composer. Assessment B also found three things A missed: the focus ring is clipped on tabs (F42), there are 15 distinct font sizes, and there are 25 distinct spacing values. The one-sided border bars (20 variants) are the product's existing idiom. They are a craft-floor ban, but polish kept them; the palette proposal below replaces them with status dots.

## What's working

- **Honest, CLI-parity copy.** Examples are "permission level yolo: every write, edit and command runs without asking", the `qm login` hints, and Settings saying which file a change is written to.
- **A well-designed permission model.** The prompt sits in the log and blocks the turn. It shows a diff and offers three graded answers, and a shell prefix can be edited before it is saved.
- **The start of a system.** There are `light-dark()` tokens, `tabular-nums` on cost columns, and a composer with `@` files, `/` commands, ↑ history, and steer and follow-up chips.

## Priority issues

1. **[F1 · P1] The composer scrolls out of view.**
   - **Evidence:** in Assessment B's measurements, after the dialogs (view 14) the textarea sits at y=936 and Send at y=1033 in a 900px window. At 1024×768 the queue-chips view is already below the fold.
   - **Why it matters:** the main input of a live session disappears.
   - **Fix:** dock it as `#composer { position: sticky; bottom: 0 }` with a surface background and a top rule. `#view` is already the scroll container. This is pure CSS.
   - **Command:** `/impeccable layout`.
2. **[F3 · P1] At the permission moment, focus is in the wrong place.**
   - **Problem:** when a prompt arrives, focus stays in the composer, where Enter queues a steer. Seven buttons are visible.
   - **Fix:**
     - Focus Allow when a prompt arrives.
     - Add keys: A to allow, D to deny, Shift+A for always.
     - While a prompt waits, Enter in the composer should say "answer the permission request first".
     - Show the diff once, as the tool card's footer.
     - Label the third button "Always allow write in this project".
   - **Scope:** this needs markup and JS (F3, F13, F31).
   - **Command:** `/impeccable harden`.
3. **[F4 · P1] Sessions cannot be told apart.**
   - **Problem:** every sidebar row and tab reads "claude-sonnet-4-5", and the view title is an opaque ID.
   - **Fix:** title each session from its first message, at about 40 characters. The second line reads "model · time · cost". This needs markup and data (F4, F14).
   - **Command:** `/impeccable clarify`.
4. **[F24, F25, palette · P2] There is no type, spacing or colour system.**
   - **Type:** 15 font sizes, seven of them between 10.7 and 12.9px, because em multipliers compound. Status text is 10.7px.
   - **Spacing:** 25 different values.
   - **Colour:** input borders are 1.70:1 in light and 2.21:1 in dark, below the 3:1 minimum. Several syntax colours are below 3.3:1 on code. The dark dialog barely separates from the page. The dark `Field` is an off-palette grey slab.
   - **Fix:** the type, spacing and palette proposals below. They are pure CSS.
   - **Commands:** `/impeccable typeset` and `/impeccable colorize`.
5. **[F16, F5, F30 · P2] The controls are scattered.** Navigation sits in three places: the header, the sidebar top and the sidebar footer. Hand off and End session are in the message row. End session takes one click with no undo. The fix is the control placement plan below. It needs markup.
   - **Command:** `/impeccable layout`.

## Persona red flags

- **Alex, a power user**
  - No app shortcuts (F40).
  - Cannot answer a prompt from the keyboard (F3).
  - Five identical session rows (F4).
  - Settings needs one Set click per row (F36).
  - Steer and follow-up keys are invisible (F6).
- **Sam, who depends on accessibility features**
  - Prompts and dialogs are not announced (F7).
  - The dialog has no focus trap (F28).
  - Control borders are below 3:1 (F8).
  - Some text is 10.7–11.5px (F24).
  - Status is shown by colour bars alone (F11).
  - Tabs have no arrow-key navigation (F39).
  - The focus ring is clipped on tabs (F42).
- **A developer who lives in the CLI**
  - The app's mono is Consolas, not the terminal's Cascadia.
  - Raw words like `user_exit` appear (F15).
  - Live and past views render the same record differently: mono in one, sans in the other (F12).

## Recommended direction

### (a) Font and type scale (pure CSS, plus one self-hosted font file)

**UI sans: Segoe UI Variable**
- `"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif`.
- It is native on Windows 11, so it costs no download and is hinted for ClearType.
- It matches the window chrome around the WebView, and has tabular figures.

**Mono: Cascadia Mono, self-hosted woff2 (OFL), weights 400 and 600, Latin subset**
- It is Windows Terminal's font, so IDs, paths, commands and diffs look the same in `qm` and in the app. It carries the identity.
- `ui-monospace` is ignored by WebView2, so today's stack falls back to Consolas.
- **Alternative** if a cross-platform or more owned voice is wanted: IBM Plex Sans with IBM Plex Mono.
- **Not recommended:** Inter, JetBrains Mono or Geist. They are the default dev-tool look and say nothing about this product.

**Scale:** the root stays at 16px and the body at 14px. Weights are 400 and 600 only, with no em font sizes and no text below 12px.

| Token | Size / line-height | Use |
|---|---|---|
| `--text-xs` | 12px / 16px | role labels, timestamps, chips, table headers, key hints |
| `--text-sm` | 13px / 20px | sidebar rows, drawer tables, secondary facts, mono and diffs |
| `--text-md` | 14px / 1.4 | body, messages, buttons, inputs; replies at 1.55 and 72ch |
| `--text-lg` | 16px / 600 | section headings, dialog titles, provider names, wordmark |
| `--text-xl` | 20px / 600 | view or session title |

### (b) Spacing scale (pure CSS; grouping by turn needs a small wrapper)

`--s-1` 4px · `--s-2` 8px · `--s-3` 12px · `--s-4` 16px · `--s-5` 24px · `--s-6` 32px · `--s-8` 48px.

- **Groups:** 8px between buttons. A label sits 4px above its control when stacked, 12px beside it when inline.
- **Exchange:** 8px between items within a turn, 24px between turns.
- **Headings:** 32px above, 8px below.
- **Controls:** buttons 30px tall, 24px inside tables. The tab bar is 36px. Sidebar rows are two lines, about 44px.
- **Density:** tables, Settings and the drawer keep their current density. Only the conversation gets more air.

### (c) Palette (pure CSS: replace the `:root` block with `light-dark()` values)

The palette is restrained:
- **Accent:** one owned "Quartermaster ink", a navy-indigo, used only for primary actions, selection and focus.
- **Amber** is the only loud colour. It means "needs you": waiting, permission prompts and yolo.
- **Status** is shown with dots instead of bars.
- **Sidebar:** gets a second neutral layer.

| Role | Light | Dark |
|---|---|---|
| `--bg` content | #ffffff | #15171a |
| `--bg-side` sidebar, tab bar, drawer header | #f5f6f8 | #101214 |
| `--bg-raised` dialog, menus, toasts | #ffffff + shadow | #1f2226, border #3a3f46 |
| `--bg-input` (replaces `Field`) | #ffffff | #1a1d21 |
| `--surface` / hover / active | #eef0f3 / #e4e7eb / #d9dde3 | #1f2226 / #2a2e33 / #353a40 |
| `--text` | #16191d | #e6e8eb |
| `--muted` | #5b616b | #a0a6b0 |
| `--line` separators | #e3e6ea | #2b2f35 |
| `--control-line` input borders (3:1 or more) | #8a919c | #6b7380 |
| `--accent` / hover / fg | #3346c8 / #2836a6 / #fff | #8ea2ff / #a9b8ff / #0d1330 |
| `--accent-soft` selected row or tab, steer chip | #e8ebfb | #232a4a |
| `--running` | #0e7a5f | #3fd0a4 |
| `--waiting` / -bg / -line | #a15c00 / #fff4e0 / #e0a040 | #f0a33a / #2e2410 / #8a5a14 |
| `--bad` / -bg | #c0362c / #fdecea | #f87171 / #3a1d1d |
| `--tool` | #7c3aed | #c4a1ff |
| `--code-bg` / `--add-bg` / `--del-bg` | #f3f4f6 / #e6f4ea / #fdecea | #1b1e22 / #12301f / #3a1d1d |
| Light syntax | str #2f7d32 · typ #8a6100 · com #6e7681 · fn #2f5fd0 (check) | One Dark set kept |
| `--cat-1`…`--cat-5` context chart | #64748b #7c3aed #3346c8 #0e7a5f #a15c00 | #94a3b8 #c4a1ff #8ea2ff #3fd0a4 #f0a33a |

The dark dialog backdrop becomes 60% black.

### (d) Control placement plan (needs markup unless marked CSS)

- **Header bar: remove it.** It takes 42px for three links.
  - "New session" and "+ New" merge into one full-width **New session** button at the top of the sidebar, under the wordmark (Ctrl+N).
- **Sidebar body**
  - An **Open** group pinned first.
  - Rows show a status dot, the title and the time; the second line is "model · $cost".
  - The selected row uses `--accent-soft`.
- **Sidebar footer**
  - A vertical nav: **Suggestions**, **Providers**, **Settings**, as icon and label rows. Suggestions moves here from the header.
- **Tab bar**
  - Each tab shows a status dot, the title and ×.
  - At the right end, a panel-icon button **Details** (Ctrl+J) replaces "Drawer".
- **Session header** (compact, sticky)
  - The title, then fact chips (model, folder, permission level, extensions).
  - On the right:
    - **Hand off**.
    - A "⋯" menu holding **End session** (confirm, or an undo toast), Copy ID and Open folder.
  - Lifecycle actions leave the composer.
- **Composer, docked at the bottom** (the docking itself is CSS). From top to bottom:
  - A status line: "● Running · turn 3 · 0:14 · ctx 6% · $0.042".
  - The queue chips.
  - An autosizing textarea. The visible "Message" label is replaced by an aria-label and a placeholder.
  - One row with key hints on the left and buttons on the right:
    - idle: **Send**;
    - busy: **Steer** (Enter), **Follow up** (Ctrl+Enter) and **Interrupt** (Esc).
- **Permission prompt**
  - It becomes the tool card's footer inside an amber border, and the diff is shown once.
  - Buttons: **Allow** (autofocused, A), **Deny** (D), then a gap, then a text button "Always allow write in this project" (Shift+A).
  - Once answered, it collapses to one line, with "Remove rule" if a rule was saved.
- **Extension dialogs**
  - A native `<dialog>` with `showModal()`, which provides the focus trap, Esc and the top layer.
  - Buttons sit right-aligned in a footer: **Yes**, **No**, **Cancel**.
- **Drawer**
  - Tabs: Cost · Context · **Requests** (renamed from Inspector) · Handoff, with a close ×.
  - It opens by default on past sessions. The past-session page then drops its own Cost and Requests (F18).
  - The Handoff empty state gets a "Hand off now" button.
- **Settings**
  - One "Write changes to" selector at the top, one fixed-width control per row, and a sticky "Save n changes" bar. Load is not primary.
  - **Wait for ticket 11's tabs.**

## All findings (43)

Status codes: **C** means pure CSS and can be done at once. **M** means it needs markup or JS. **Done** means it was fixed in pass 1.

| ID | P | Heuristic | Where | What | Fix | Kind |
|---|---|---|---|---|---|---|
| F1 | P1 | 1 | `#composer` | Scrolls below the fold (B: y=936 in a 900px window) | sticky bottom dock | C |
| F2 | P1 | 1 | live view | No running indicator, elapsed time, or live cost and context | status line above the composer | M |
| F3 | P1 | 5,7 | permission prompt | Focus stays in the composer; Enter steers | focus Allow, keys A/D/Shift+A | M |
| F4 | P1 | 6 | sidebar, tabs | Every session has the same name | title from first message | M |
| F5 | P1 | 3,5 | composer | End session is one click, next to Hand off | session menu with confirm or undo | M |
| F6 | P1 | 4,6 | composer | Steer and follow-up keys, `@`, `/` and ↑ are invisible | Steer / Follow up buttons when busy; hint line | M |
| F7 | P1 | a11y | `#live` | Prompts and dialogs are not announced | `role=log aria-live`, `alertdialog`, title prefix | M |
| F8 | P2 | a11y | `--control-line` | Input and button borders 1.70:1 / 2.21:1 | #8a919c / #6b7380 | C |
| F9 | P2 | a11y | selected sidebar row | Muted 4.47:1 and warn 4.01:1 on `--surface-active` | `--accent-soft` row, 12px status | C |
| F10 | P2 | a11y | syntax tokens | str, typ, com, fn below 4.5:1 on code-bg | new light values | C |
| F11 | P2 | 4 | `.session-item` bars | Busy green 2.54:1; idle blue reads as "selected" | status dots via `::before` | C |
| F12 | P2 | 4 | live `.item.meta > pre` | Monospace in the live view, sans for the same record when past | `font-family: inherit` | C |
| F13 | P2 | 8 | prompt + tool card | Diff shown twice | prompt as the card's footer | M |
| F14 | P2 | 8 | live header | Session ID is the headline; 3–4 lines of facts | title + fact chips | M |
| F15 | P2 | 2 | `statusWords`, session_end | "ended (user_exit)" | human words | M |
| F16 | P2 | 4 | header, sidebar | Navigation in three places; New duplicated | placement plan | M |
| F17 | P2 | 2,6 | `#drawer-toggle` | Labelled "Drawer" | "Details" panel icon, Ctrl+J | M |
| F18 | P2 | 8 | past session + drawer | Cost and Requests shown twice | drawer only | M |
| F19 | P2 | layout | drawer Context | Table overflows (1031 vs 576px) | fixed layout, wrapping excerpt | C |
| F20 | P2 | 8 | sessions list | Folder rows about 90px tall; "(anthropic, USD)" on every row | last folder segment; currency in header | M |
| F21 | P2 | 4 | `style.css` primary selectors | Primary chosen by position: Settings "Load" is primary | explicit `.primary` | M |
| F22 | P2 | 4 | tabs | Three tab idioms | one `[role=tab]` style | C |
| F23 | P2 | 4 | link-like controls | Four styles of link-button | nav rows vs inline links | C |
| F24 | P2 | a11y | type | 15 sizes, as small as 10.7px | 5-step rem scale, 12px floor | C |
| F25 | P2 | 8 | spacing | 25 values; turns not grouped | 4px scale; turn wrapper | C/M |
| F26 | P2 | dark | dialog | Backdrop barely dims; dialog same colour as page | raised surface, 60% backdrop | C |
| F27 | P2 | dark | inputs | `Field` renders #3b3b3b, off-palette | `--bg-input` | C |
| F28 | P2 | 3 | `dialog.tsx` | No focus trap or focus restore | native `<dialog>` | M |
| F29 | P2 | 1 | `statusWords` | "waiting for permission" during an extension dialog | "waiting for you" | M |
| F30 | P2 | 9,10 | Hand off | Disabled with no reason; empty Handoff tab is a dead end | header placement; empty-state button | M |
| F31 | P2 | 5 | "Always allow write" | Scope only in a tooltip; no undo | label scope; "Remove rule" | M |
| F32 | P3 | states | disabled primary | Pale blue reads as active | neutral disabled style | C |
| F33 | P3 | craft | glyph icons | ×, +, → used as icons | one icon set (Lucide 16px) | M |
| F34 | P3 | craft | side bars | Toast 4px bar, project-row inset bar | full borders, chips | C |
| F35 | P3 | craft | browser surfaces | Default scrollbars and caret; "Message" label costs a line | `scrollbar-color`, `caret-color`; placeholder | C/M |
| F36 | P2 | 7 | Settings | One Set per row; Set buttons zigzag | batch save bar (after ticket 11) | M |
| F37 | P3 | states | New session | Model select empty, no hint | disabled "choose a provider first" | M |
| F38 | P3 | tokens | context chart | Hard-coded hues | `--cat-1…5` | C |
| F39 | P2 | a11y | `tabs.tsx`, `drawer.tsx` | No roving tabindex or arrow keys | roving tabindex | M |
| F40 | P2 | 7 | app | No shortcuts | Ctrl+N, Ctrl+J, Ctrl+1–9, Esc to interrupt, Ctrl+L | M |
| F41 | P2 | 1 | live facts line | Says "running" while the tab says "idle" | drop status from facts | M |
| F42 | P2 | a11y | `#tabs` | `overflow-x:auto` clips the focus ring by about 4px (B) | inset focus ring on tabs | C |
| F43 | P3 | 4 | ticket 03 markup | `.item.meta.blocked`, `.typed.meta` unstyled; Inspector `.source` gets the pill style | style blocked as `--bad`, typed as muted | C |

Also seen, not in the findings:
- A reply held while a steer arrives splits into two "model" items. That is `state/sessions.ts`, which this work does not touch.
- Toasts stay until clicked and cover the log.
- Small hit targets: queue-chip × is 16×20 and the sidebar rows are 18px tall.

---

# Pass 1: safe polish (committed)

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
