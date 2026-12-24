After code changes, run `bun run typecheck` and `bun run test:affected`.

Before opening a pull request, run all of `bun run test`, with its exit code checked: `test:affected` follows imports, so it misses tests that reach the change through a running `qm`. No test is known to fail; one that does is a finding.

Measure speed in the packaged app's window (`scripts/check-desktop-first-command.ts`), not with `qm serve` alone. Compare builds made at about the same time: Windows checks a new file for longer.

A change to how the conversation looks is checked on a long, busy session (`test/ui-calm-chat.test.ts`), not only a short one. A rule that says what something does is tried first with the cases it must never get wrong.
