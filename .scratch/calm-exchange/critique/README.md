# Milestone six: critique of every view

Written 2026-12-11 with the impeccable skill's critique method (`reference/critique.md`, `reference/critique-rubric.md`). This run is degraded: one reviewer, judging the screenshots by eye and reading the code. The skill's engine and detector were not run (they download a binary), and there were no separate A/B sub-agents. Shots are at 1440×900, light and dark: `shots/` for every view, and `../shots/current-dark-*` for the new live view. Earlier critiques: `.scratch/ui-polish/review.md` and `.scratch/minimal-chat/critique.md`. Several of their open findings come back here, with new evidence.

Line numbers refer to commit `f354e0d`. When this was written, the worktree had uncommitted edits from another session, and they move `ui/style.css` lines after 486 down by one.

Each file has a one-paragraph verdict, then a ranked table (rank, rating, what, where, effort).

| File | View |
|---|---|
| [sidebar.md](sidebar.md) | Sidebar: session rows, the folder groups, the footer nav |
| [sessions.md](sessions.md) | Sessions list (home) |
| [past-session.md](past-session.md) | A past session's page |
| [inspector.md](inspector.md) | Drawer: the Inspector tab, plus the drawer's chrome (toggle, tabs) |
| [usage.md](usage.md) | Drawer: Usage (context; Reprice from the code only) |
| [handoff-proposals.md](handoff-proposals.md) | Drawer: Handoff and Proposals |
| [new-session.md](new-session.md) | New-session form |
| [settings.md](settings.md) | Settings (General tab) |
| [providers.md](providers.md) | Providers |
| [suggestions.md](suggestions.md) | Suggestions |
| [prompts-dialogs.md](prompts-dialogs.md) | Permission prompts, queue chips, extension dialogs, toasts |
| [live.md](live.md) | The new live view: head, Exchange, cards, Working Line, composer |

## Fixed in this milestone

Every item rated high, and every item estimated under one hour. The rest go to the roadmap's Later list with their rank: sidebar#5, sessions#4, past-session#3, inspector#6, usage#2, new-session#4, settings#2–4, providers#2 and prompts-dialogs#5.

- [ ] sidebar#1: Rows titled by the model id, so sessions look identical (`ui/components/sidebar.tsx:134`) — high, 2 h
- [ ] sidebar#2: Sidebar times are local; the table and facts say UTC, so one session shows two dates (`ui/components/sidebar.tsx:137`, `ui/views/sessions.tsx:32`) — high, 45 min
- [ ] sidebar#3: Raw reason codes "ended (user_exit)", "ended (handoff)" (`ui/state/session-list.ts:139`) — medium, 20 min
- [ ] sidebar#4: Delete is hover-only muted text, an 18px-tall target (`ui/style.css:121–124`) — medium, 20 min
- [ ] sidebar#6: Folder group shows only the last segment; same-named leaves collide (`ui/components/sidebar.tsx:80`) — low, 30 min
- [ ] sidebar#7: Dark New session is the loudest thing on every screen (`ui/style.css:73`, `ui/style.css:109`) — low, 30 min
- [ ] sessions#1: Folder column clipped at the right edge at 1440px in both themes (`ui/style.css:164`, `ui/style.css:169`, `ui/views/sessions.tsx:27`) — high, 30 min
- [ ] sessions#2: "(anthropic, USD)" repeated in every cost cell (`ui/views/sessions.tsx:25`) — medium, 30 min
- [ ] sessions#3: Table says "running" where the sidebar says "idle" (`ui/views/sessions.tsx:26`) — medium, 45 min
- [ ] sessions#5: Total shown as a lone bullet (`ui/views/sessions.tsx:33–37`) — low, 10 min
- [ ] sessions#6: "Details" toggle shown on pages with no session, opens an empty drawer (`ui/components/tabs.tsx:22–32`) — low, 20 min
- [ ] past-session#1: The Exchange starts below the fold, under facts, Cost and Requests (`ui/views/session.tsx:42–70`) — high, 2 h
- [ ] past-session#2: Requests shown twice with the drawer on Inspector (`ui/views/session.tsx:66`) — medium, 45 min
- [ ] past-session#4: Continue is a grey, disabled-looking button glued to a sentence fragment (`ui/components/continue-offer.tsx`) — medium, 20 min
- [ ] past-session#5: Lone "Reprice" and "Usage" links with no context (`ui/views/session.tsx:57–65`) — medium, 30 min
- [ ] past-session#6: Amber "project" chip reads as a warning (`ui/style.css:402`) — low, 15 min
- [ ] past-session#7: The message bubble floats mid-page in the left-pinned column (`ui/style.css:184`, `ui/style.css:222`) — low, 20 min
- [ ] inspector#1: The open "Details" toggle looks like a second selected drawer tab (`ui/style.css:155`, `ui/components/tabs.tsx:22–32`) — high, 30 min
- [ ] inspector#2: Tab "Inspector", heading "Requests": one thing, two names (`ui/state/drawer.ts:11`, `ui/views/inspector.tsx:94`) — medium, 15 min
- [ ] inspector#3: "sent" bars are 1–2px slivers at 4.7% (`ui/style.css:299–300`) — medium, 20 min
- [ ] inspector#4: The request number (one digit) is the only link into a request (`ui/views/inspector.tsx` RequestsSection) — medium, 30 min
- [ ] inspector#5: A three-line glossary paragraph before every requests table (`ui/views/inspector.tsx` RequestsSection) — medium, 30 min
- [ ] inspector#7: The no-session drawer text omits Usage and Proposals (`ui/components/drawer.tsx:41`) — low, 10 min
- [ ] usage#1: The full-width composition bar reads as a full context (`ui/views/usage.tsx:62–66`, `ui/style.css:277`) — high, 45 min
- [ ] usage#3: The turn message is truncated while the context column has room to spare (`ui/style.css:268`) — medium, 15 min
- [ ] usage#4: A three-line key paragraph before the table (`ui/style.css:263`, `ui/views/usage.tsx`) — medium, 30 min
- [ ] usage#5: Tiny segments draw bracket-like marks in the turn bar (`ui/style.css:278`) — low, 20 min
- [ ] usage#6: "Largest parts of request 4" does not say it is the last (`ui/views/usage.tsx:190`) — low, 10 min
- [ ] handoff-proposals#1: The Handoff empty state is a dead end (`ui/components/drawer.tsx:93`) — medium, 30 min
- [ ] handoff-proposals#2: The drawer panels' headings and top offsets disagree; "Improvement Proposals" is in Title Case (`ui/components/proposals.tsx:62`, `ui/style.css:97`) — medium, 20 min
- [ ] handoff-proposals#3: "/retro" is not explained as a composer command (`ui/components/proposals.tsx:64`) — low, 10 min
- [ ] handoff-proposals#4: Nothing says Proposals covers all sessions (`ui/components/proposals.tsx:61–64`) — low, 10 min
- [ ] new-session#1: Model is an empty 38px select until a provider is chosen (`ui/components/start-fields.tsx:32`) — medium, 20 min
- [ ] new-session#2: Start is enabled and primary with nothing chosen (`ui/views/new-session.tsx:33`) — medium, 30 min
- [ ] new-session#3: "Recent:" sits 8px off the controls' column (`ui/style.css:157`) — medium, 15 min
- [ ] new-session#5: The intro names fields that are not shown yet (`ui/views/new-session.tsx`) — low, 10 min
- [ ] new-session#6: Controls with three ragged right edges (`ui/components/start-fields.tsx`, `ui/style.css:77`) — low, 15 min
- [ ] new-session#7: Permission options lead with the enum "ask:" (`ui/components/start-fields.tsx`) — low, 10 min
- [ ] settings#1: Change controls of content width, so Set buttons zigzag (`ui/style.css:406`, `ui/views/settings.tsx:228–245`) — medium, 30 min
- [ ] settings#5: Bold mono file paths heavier than the heading (`ui/views/settings.tsx:48–55`, `ui/style.css:445`) — medium, 15 min
- [ ] settings#6: A "default" chip on every row (`ui/views/settings.tsx` From cell, `ui/style.css:400`) — low, 20 min
- [ ] settings#7: Unclear "applies over yours" (`ui/views/settings.tsx:113`) — low, 10 min
- [ ] providers#1: Log out has the same weight as Log in again, with no confirm (`ui/views/providers.tsx:61–65`) — medium, 20 min
- [ ] providers#3: "Log in" is not primary for a logged-out provider (`ui/views/providers.tsx:58`) — low, 15 min
- [ ] providers#4: The Enterprise domain field is shown to everyone (`ui/views/providers.tsx:52–56`) — low, 30 min
- [ ] providers#5: Cards 50rem wide with their content in the left third (`ui/style.css:475`) — low, 10 min
- [ ] suggestions#1: The empty result does not name the rules that ran (`ui/views/suggestions.tsx:100–118`) — medium, 45 min
- [ ] suggestions#2: A bare form: a 165px number field, Show, and a line restating it (`ui/views/suggestions.tsx:80–85`, `ui/views/suggestions.tsx:103`) — medium, 20 min
- [ ] suggestions#3: "Suggestions" and "Proposals" are near-synonyms, unexplained (`ui/views/suggestions.tsx:79`, `ui/components/proposals.tsx:62–64`) — low, 15 min
- [ ] prompts-dialogs#1: A permission prompt does not take focus or keys, and Enter steers instead (`ui/components/permission-prompt.tsx:94–112`, `ui/components/composer.tsx`) — high, 1 h
- [ ] prompts-dialogs#2: The extension dialog is not modal: the sidebar, tabs and drawer stay live, there is no focus trap and no focus restore (`ui/components/dialog.tsx:51–60`, `ui/style.css:505`) — high, 1 h
- [ ] prompts-dialogs#3: A no-change write asks permission over "… 2 unchanged lines"; the card says "+0 -0" (`ui/components/permission-prompt.tsx:38–41`, `ui/components/diff.tsx`) — high, 45 min
- [ ] prompts-dialogs#4: Says "waiting for permission" during an extension dialog (`ui/state/session-list.ts:133`, `ui/components/tabs.tsx:41`) — medium, 45 min
- [ ] prompts-dialogs#6: The info toast never goes away by itself and has no × (`ui/components/dialog.tsx:117–127`, `ui/style.css:514–518`) — medium, 30 min
- [ ] prompts-dialogs#7: "Always allow write" does not say its scope (`ui/components/permission-prompt.tsx:107–109`) — medium, 15 min
- [ ] prompts-dialogs#8: Select-dialog options look like text inputs (`ui/style.css:509`) — medium, 20 min
- [ ] prompts-dialogs#9: Confirm's No and Cancel are not told apart (`ui/components/dialog.tsx:64–75`) — low, 15 min
- [ ] prompts-dialogs#10: The dialog's "ask" label reads as a verb (`ui/components/dialog.tsx:61`) — low, 10 min
- [ ] live#1: The model picker is clipped by the footer's overflow (`ui/style.css:217`, `ui/style.css:572`) — high, 30 min
- [ ] live#2: Dimmed text (the last turn's Working Line, a search that found nothing) falls below AA through opacity (`ui/style.css:613`, `ui/style.css:620`) — high, 20 min
- [ ] live#3: "Jump to latest" covers Exchange text (`ui/style.css:216`, `ui/views/live.tsx:296–309`) — medium, 30 min
- [ ] live#4: The head line is not in the Exchange's column (x≈401 against x≈493) (`ui/style.css:195–196`) — medium, 20 min
- [ ] live#5: Context shown twice in the footer, in two forms and two warning colours (`ui/views/live.tsx:362–375`, `ui/components/context-meter.tsx:47`, `ui/style.css:594–597`, `ui/style.css:624`) — medium, 30 min
- [ ] live#6: Interrupt shown, faded, while idle (`ui/components/composer.tsx:254–256`, `ui/style.css:468`) — medium, 10 min
- [ ] live#7: End session is one click, with no confirm (`ui/views/live.tsx:121–123`) — medium, 45 min
- [ ] live#8: Two different controls both called "Details" (`ui/views/live.tsx:102`, `ui/components/tabs.tsx:31`) — medium, 10 min
- [ ] live#9: The Ctrl+O hint is 11px, its O reads as a zero, and it shows with no cards (`ui/style.css:618`, `ui/views/live.tsx:59–61`) — medium, 10 min
- [ ] live#10: An opened turn shows raw cost and decision log lines between the cards (`ui/components/exchange.tsx:108–113`, `ui/components/exchange.tsx:132`, `ui/state/sessions.ts:321`) — medium, 45 min
- [ ] live#11: The same model is labelled by id in one place and by name in another (`ui/components/model-menu.tsx:90–100`) — low, 30 min
- [ ] live#12: The Exchange is cut off flat at the footer's edge, with no fade or rule (`ui/style.css:214`, `ui/style.css:217`) — low, 15 min
