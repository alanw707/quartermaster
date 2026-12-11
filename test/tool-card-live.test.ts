import { expect, test } from "bun:test";
import { redirectsOutput } from "../ui/format.ts";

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
