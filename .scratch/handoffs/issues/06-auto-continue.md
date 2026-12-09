# 06: Auto-continue

**What to build:** With `handoff.autoContinue` on, an automatic Handoff starts its new session at once, on the same provider, model, folder and permission level, and sends the Handoff as its first message. After `handoff.autoContinueLimit` automatic Handoffs in a row (default 3) it waits for the developer instead. Any message the developer types resets the count.

**Blocked by:** 03, 04

**Status:** done

**Covers stories:** 27, 28, 29

- [x] `handoff.autoContinue` (default `false`) and `handoff.autoContinueLimit` (default 3, a whole number above zero) are read and checked with the other `handoff` settings.
- [x] Only the automatic trigger auto-continues. `/handoff` always waits for the developer.
- [x] The count travels in `started_from` (`autoContinueCount`). A message the developer types resets it to zero, and at the limit the runner waits as if auto-continue were off, saying why.
- [x] Permission prompts are still asked in an auto-continued session.
- [x] The rule that one Handoff starts one session holds for auto-continue too.
- [x] Tests through `qm run`: a chain of automatic Handoffs that stops at the limit; a typed message resets the count; `/handoff` does not auto-continue; a permission prompt in an auto-continued session.

## Comments

**2026-12-09, done.** Tests: `test/handoff-auto-continue.test.ts`, through `qm run` against the fake Anthropic provider. Auto-continue does not depend on the wire format. Besides the four the ticket names, the tests cover: the limit counting across sessions, auto-continue being off by default, the second-start refusal, and bad settings.

### Where it lives (for 07)

- **Settings** (`src/handoff-settings.ts`): `autoContinue` (default `false`) and `autoContinueLimit` (default 3, a whole number above zero). They are checked like `contextShare`: a bad value throws, naming the file, before any record is made.
- **The decision** is on the session, because the session holds the count. `session.autoContinueDecision: AutoContinue` (`src/runner.ts`) is:
  ```ts
  type AutoContinue = { do: "start"; count: number; limit: number } | { do: "wait" } | { do: "limit"; limit: number };
  ```
  - `wait`: the setting is off.
  - `limit`: `limit` automatic Handoffs in a row have already auto-continued, so this one waits as if the setting were off.
  - `start`: start now, carrying `count`.

  Read it only for a Handoff from the trigger (`handoffDue`), never for one the developer asked for. `qm run` reads it before `requestHandoff`. Reading it after drafting would also work, since a drafting turn does not change the count.
- **Starting:** `startFromHandoff(handoff, { onEvent, readAnswer, autoContinueCount: decision.count })`.
  - Pass no other settings, so the old session's are used: provider, model, folder, permission level and tool output cap.
  - It writes `started_from` `{ sessionId, text, autoContinueCount }`. A start by hand leaves `autoContinueCount` out.
  - The second-start refusal (`HandoffAlreadyStarted`) applies as before.
- **The count** (`Session.autoContinueCount`, private) starts from `started_from.autoContinueCount`, or 0.
  - `turn()` resets it to 0 for any message other than a drafting message (one with a marker) or a started session's first message (the Handoff itself).
  - So `qm serve` gets the reset for free when a typed message goes through `session.turn(text)`.
- **`qm run`** (`src/cli.ts`): `handOff("automatic" | "asked")`.
  - On `start`, it shows the Handoff, prints `qm: auto-continue: starting a new session from the Handoff (n of N in a row).`, and starts without asking anything.
  - On `limit`, it prints `qm: auto-continue stopped after N automatic Handoff(s) in a row, the limit set by handoff.autoContinueLimit; the Handoff waits for you.`, then offers `[s]tart · [e]dit · [q]uit` as usual.

### What 07 needs to show auto-continue in the app

- After each turn, when `handoffDue` is set, the serve loop should:
  - read `session.autoContinueDecision`;
  - request the Handoff;
  - on `start`, call `startFromHandoff` with `autoContinueCount` and move the page to the new session, announced like a start the developer made;
  - on `limit`, show the stop reason beside the Handoff and its start button.
- The app's Handoff button is the asked-for case: it never auto-continues.
- Permission prompts in the auto-started session go through the page's usual permission flow, since `readAnswer` is the client's.
- The chain view could show `started_from.autoContinueCount` (for example "auto-continued, 2 of 3"). The record has it; `SessionSummary.from` does not carry it yet.

### Judgement calls

- **What the limit counts.** With a limit of 3, three Handoffs in a row auto-continue and the fourth waits. That reads "stop and wait for me after 3 automatic Handoffs in a row" as three automatic starts.
- **What resets the count.** A start by hand (`[s]tart` at the limit, or `qm run --from`) records no count, so the next session counts from 0: the developer has stepped in. Answering `[r]etry · [b]uild` after a drafting failure is not a typed message and does not reset the count.
- **Drafting failures.**
  - At the context limit, a rule-built Handoff auto-continues like a drafted one, even though its Next steps section is empty.
  - Other failures still stop at `[r]etry · [b]uild`. The Handoff that follows auto-continues when the count allows.
- **A start that cannot connect** (`GatewayError`) now adds `qm: the Handoff is not started; start it later with qm run --from <id>`. Not covered by tests: through `qm run`, only auto-continue reaches `connect` without credentials (the start questions ask again when a provider cannot list its models), and credentials cannot be removed in the middle of a run.
- **Not added:** a `GLOSSARY.md` entry for "Auto-continue". The spec's wording was enough here.
