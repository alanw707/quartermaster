# 03: The automatic trigger and its settings

**What to build:** After a turn whose context share is at or past `handoff.contextShare`, the runner drafts a Handoff before reading the next message, as `/handoff` does. The setting is read from `config.json` under `handoff`, apart from the context warning, and `null` turns the automatic trigger off. A session whose context limit is unknown says so once at start: only `/handoff` will work.

**Blocked by:** 02

**Status:** done

**Covers stories:** 1, 2, 3, 5, 6

- [x] `handoff.contextShare` (default 0.8, a number from 0 to 1, or `null` for off) is read and checked as `warnings` is today, naming the file when it is wrong.
- [x] The check runs only after a turn ends, never between the tool calls inside a turn.
- [x] Past the share, the drafting turn runs at once, and the CLI shows that the Handoff was triggered by the context share, with the figure.
- [x] `warnings.contextShare` still warns on its own, so warning at 0.7 and handing off at 0.85 works.
- [x] With no known context limit, session start prints once that the automatic Handoff is off and `/handoff` still works, and the trigger never fires.
- [x] Tests through `qm run`: the trigger fires after the turn that passes the share and not before; `null` turns it off; an invalid setting is refused; the unknown-limit notice.

## Comments

**2026-12-08, done.** Tests: `test/handoff-trigger.test.ts`, through `qm run` against the fake Anthropic provider (the trigger does not depend on the wire format). `test/serve-reprice.test.ts` now sets `handoff.contextShare: null` for its turn past the window, which would otherwise draft a Handoff.

### Where the settings are read (for 06 and 09)

- `src/handoff-settings.ts`: `HandoffSettings`, `DEFAULT_HANDOFF_SETTINGS` (`{ contextShare: 0.8 }`), `loadHandoffSettings()`. Ticket 06 adds `autoContinue` and `autoContinueLimit` here, checked the same way.
- The config file is read through `readConfigSection(name)` in `src/warnings.ts`, which `loadWarningSettings` uses too. A bad file or value throws an `Error` naming the file. `qm run` exits non-zero before the first request, and no record is made.
- The range is the same as `warnings.contextShare`: above 0 and at most 1, or `null`. The ticket says "from 0 to 1", but `0` is refused, because a share of 0 would hand off after every turn. This is tested.
- `Session` loads the settings once, in its constructor, before the record is created. They are private there.
- Ticket 09: the suggestion for lowering `handoff.contextShare` can read the value from `loadHandoffSettings()`. Nothing records it.

### How the runner signals an automatic vs on-demand Handoff

- Once a turn has ended, after `turn_usage` and the warnings, `Session` sets `session.handoffDue: HandoffTrigger | undefined`, defined as `{ turn, context: { tokens, limit, countedLocally? }, threshold }`. It is set only when the share is at or past the setting and the limit is known.
- The next turn clears it. It is never set by:
  - a drafting turn (one with a marker), so a failed draft cannot loop;
  - an interrupted turn, since Ctrl+C hands the prompt back.
- It reads `undefined` once the session has ended.
- `session.handoffTriggerUnavailable` is true when the trigger is on but the context limit is unknown. `qm run` then prints at each session start: `qm: the context limit of <model> is unknown, so the automatic Handoff is off; /handoff still works.` Nothing is printed when the trigger is off (`null`).
- In `qm run` (`src/cli.ts`), `/handoff` and the trigger share the closure `handOff()`. After each user turn, and after a started session's first turn, the loop does this while `session.handoffDue` is set:
  - prints `qm: ${describeTrigger(due)}: drafting a Handoff.`;
  - calls `handOff()`, which calls `requestHandoff(session)`.
- The automatic case is the one where the loop acted on `handoffDue`. `requestHandoff` takes no trigger argument, and the record does not say which case it was: the drafting `user_message` is the same either way.
- Ticket 06 (auto-continue): decide the "start" in that loop. Only an automatic Handoff (from `handoffDue`) auto-continues, and that is where to count them.
- Ticket 07: `qm serve` should check `handoffDue` after each turn in the same way, and show `handoffTriggerUnavailable` at start. If the app needs to tell an automatic Handoff from an asked-for one after the fact, add a field to the drafting marker (`WrittenByQuartermaster`) then.
