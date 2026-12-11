import { expect, test } from "bun:test";
import { describeCommand, redirectsOutput } from "../ui/format.ts";

/**
 * A running command's card says why it shows nothing when the command sends
 * its output to a file (milestone six): the rule that decides it.
 */

test("a command that sends its output to a file is told apart", () => {
  for (const command of [
    "$log = Join-Path $env:TEMP 'x.log'; bun test *> $log; Get-Content $log -Tail 32",
    "bun test > out.txt",
    "bun test >> out.txt",
    "bun test 1> out.txt",
    "bun test | Out-File out.txt",
    "dir | Set-Content list.txt",
  ]) {
    expect(redirectsOutput(command)).toBe(true);
  }
});

test("a command that only moves its errors, or compares, or has an arrow, is not", () => {
  for (const command of [
    "bun test",
    "bun test 2>&1",
    "git status 2>$null",
    "Get-ChildItem | Where-Object { $_.Length -gt 1000 }",
    "bun -e \"[1,2].map((x) => x)\"",
    "Write-Output 'a->b'",
  ]) {
    expect(redirectsOutput(command)).toBe(false);
  }
});

test("a command's card names the statement that does the work, without setup or redirections", () => {
  expect(describeCommand("$log = Join-Path $env:TEMP ('qm-review-' + [guid]::NewGuid() + '.log'); bun test *> $log; $code=$LASTEXITCODE; Get-Content $log -Tail 32; Write-Output $log; exit $code")).toEqual({ main: "bun test", more: 1 });
  expect(describeCommand("cd /d/Git/app && bun test --timeout 30000 test/a.test.ts 2>&1 | Select-Object -Last 40")).toEqual({ main: "bun test --timeout 30000 test/a.test.ts", more: 0 });
  expect(describeCommand("git status --short; git log --oneline -3")).toEqual({ main: "git status --short", more: 1 });
  // Only printing: that is what it does.
  expect(describeCommand("Write-Output 'hello from the shell'; exit 3")).toEqual({ main: "Write-Output 'hello from the shell'", more: 0 });
  // A ; inside quotes does not split.
  expect(describeCommand("node -e \"a(); b()\"")).toEqual({ main: "node -e \"a(); b()\"", more: 0 });
  // Lines are statements too.
  expect(describeCommand("npm ci\nnpm run build")).toEqual({ main: "npm ci", more: 1 });
});
