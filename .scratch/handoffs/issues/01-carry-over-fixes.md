# 01: Carry-over fixes from milestone one

**What to build:** Three small output faults found in milestone one's real run (ticket 13 of the core-cli spec) are fixed on the command line, and in the app wherever it shows the same words (`cliText`).

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 36, 37, 38

- [x] A turn whose request the provider rejected prints and records no cost (no `0.000000 (copilot, credits)`), shows that it has no usage, and is not counted as a priced session in `qm sessions`, `qm cost` or the app's session list.
- [x] A rejection line does not end with `..` when the provider's message already ends with a full stop.
- [x] The Ctrl+C hint at the empty prompt prints once. Find out first whether the second print came from a second press or from the hint being re-printed, and write the cause in Comments.
- [x] Tests through the existing seam (the fake providers behind `qm run`) for each fix. The other command-line output tests stay green unchanged.

## Comments

- **All three faults were already fixed in milestone one** by core-cli ticket 15 (commit e1d05de: "turns with no response cost 'none'", "no `..` endings", "Ctrl+C hint without a time window"). That ticket landed after these stories were written from ticket 13's Comments. This ticket adds tests for the cases that had none: the exact scenario ticket 13 reported, and the app's list. `src/` is unchanged, so the command line's output is unchanged.
- **Rejected turn (story 36), on Copilot.** New test in `test/copilot-session.test.ts`. A priced Copilot model (`claude-sonnet-4.6`, in credits) has its request rejected with a 400 whose message ends in a full stop. The test checks `turn 1 cost: none (no response)`, `session cost: no usage`, `cost: null` and `requests: 0` in the record, `no usage` and no total in `qm sessions`, and `none (no response)` in `qm cost`. No `0.000000` or `..` may appear anywhere. Run against `src/` from before e1d05de, the test fails on exactly the output ticket 13 saw: `turn 1 cost: 0.000000 (copilot, credits) = $0.000000 (copilot, USD)` and `...not supported.. The provider rejected...`. The Anthropic tests in `test/retry.test.ts` are unchanged.
- **Rejected turn on Codex** (ticket 13 saw `$0.000000 (codex, USD, notional)`). New test in `test/codex.test.ts` (added after the review below): a priced Codex model has its request rejected with the real refusal text, which ends in a full stop. The test checks `none (no response)`, `no usage`, `cost: null`, no `$0.000000` and no `..`. On the source from before e1d05de it fails with `turn 1 cost: $0.000000 (codex, USD, notional)`.
- **The app's session list.** `GET /api/sessions` is built by the same `sessionList()` as `qm sessions`, so it was fixed along with it, but no test checked it. New test in `test/serve-sessions.test.ts`: a session whose only turn was rejected has `cost: null` and `costText: "no usage"`, matching what `qm sessions` prints, and appears in neither `totals` nor `unpriced`. `qm serve` did not exist before e1d05de, so the failing check was done by breaking the code instead: when `sessionList()` counts sessions with no response as unpriced, the test fails.
- **Rejection line `..` (story 37).** Covered by both new tests and by `test/retry.test.ts`. The rejection line, the "partway" line and the other failure lines all end through one `sentence()` helper.
- **Ctrl+C hint printed twice (story 38). Cause: two presses more than two seconds apart, not a re-print.** Evidence:
  - The hand run's own screen capture, taken by that session's `read_terminal`, shows `>`, the hint, a blank line, the hint again, then the PowerShell prompt. The person had been told to press the second time "within two seconds".
  - I probed it in a real console: a new console window for each run, and a helper that attaches to that console and calls `GenerateConsoleCtrlEvent`. A bare Bun process with `process.on("SIGINT")` and a pending `Bun.stdin` read gets exactly one SIGINT per Ctrl+C, and the console read is not disturbed. Next, `qm run` from `src/` before e1d05de (`DOUBLE_PRESS_MS = 2_000`). Two presses 0.3 s apart print the hint once and end the session (`session_end` `interrupt`). Two presses 2.5 s apart print the hint twice, and the session keeps running. So one press never printed the hint twice. The second hint came from a second press after the window had closed, and a third press ended the session. That matches the capture.
  - Current code has no window: an armed flag, cleared when a line is entered. Two presses 1 s apart give one hint, then `session_end` `interrupt`. The existing test `Ctrl+C twice at the prompt ends the session, however long the pause between the presses` in `test/interrupt.test.ts` (presses 2.5 s apart, one hint) already checks this.
- **Review (two-axis, against 92afd62).** Spec: `src/` was confirmed to give the fixed behaviour on every path, and the app shows the server's `costText` and `cliLine` rather than working out a cost of its own. The one gap found, Codex's notional path untested, is covered by the Codex test above. Standards: no hard violations. The app-list test now has the file's `30_000` timeout and checks the printed row against the API's `costText`, not against a literal. A repeated `price unknown` check in the Copilot test was removed.
- Checked: `bun test` and `bun run test:exe` 238 pass, `bun run typecheck` clean.
