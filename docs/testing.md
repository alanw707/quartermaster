# Before a pull request

- **Run all of `bun run test`, and check its exit code.** `test:affected` follows imports, so it misses tests that reach a change through a running `qm`. No test is known to fail; one that does is a finding.
- **Measure speed in the packaged app's window** (`scripts/check-desktop-first-command.ts`), not with `qm serve` alone, which hid a 14 s wait. Compare builds made at about the same time: Windows checks a new file for longer.
- **Look at a change to the conversation on a long, busy session** (`test/ui-calm-chat.test.ts`), not only a short one.
- **Try a rule that says what something does with the cases it must never get wrong**, before it is reviewed.
