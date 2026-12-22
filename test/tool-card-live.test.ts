import { expect, test } from "bun:test";
import { approxTokens, describeCommand, shellSummary, thoughtLine, money, redirectsOutput, tokens, took } from "../ui/format.ts";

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

test("token, time and cost figures read at a glance", () => {
  expect([940, 1000, 12_340, 99_999, 142_418, 1_234_567].map(tokens)).toEqual(["940", "1k", "12.3k", "100k", "142k", "1.2M"]);
  expect(approxTokens(3251)).toBe("≈ 813 tokens");
  expect([850, 1200, 3000, 185_000].map(took)).toEqual(["850ms", "1.2s", "3s", "3m 5s"]);
  expect(money({ provider: "anthropic", unit: "USD", amount: 0.045945 })).toBe("$0.046");
  expect(money({ provider: "anthropic", unit: "USD", amount: 0.00312 })).toBe("$0.0031");
  expect(money({ provider: "anthropic", unit: "USD", amount: 1.5 })).toBe("$1.5");
  expect(money({ provider: "copilot", unit: "credits", amount: 2, notional: true })).toBe("2 credits (notional)");
});

test("a thought's line is its summary's first line, markdown marks taken off", () => {
  expect(thoughtLine("**Designing async parser**\n\nI'm weighing chunked reads.")).toBe("Designing async parser");
  expect(thoughtLine("\n\n## Planning the `fix`\nmore")).toBe("Planning the fix");
  expect(thoughtLine("   ")).toBeUndefined();
  expect(thoughtLine("x".repeat(150))).toBe(`${"x".repeat(100)}…`);
});

test("a shell call's summary is one short line; without one, or for another tool, there is none", () => {
  expect(shellSummary("shell", { command: "bun test", summary: " Run the\n tests. " })).toBe("Run the tests");
  expect(shellSummary("shell", { command: "x", summary: "a".repeat(300) })).toBe("a".repeat(100) + "…");
  for (const args of [{ command: "x" }, { command: "x", summary: "  " }, { command: "x", summary: 4 }, undefined]) expect(shellSummary("shell", args)).toBeUndefined();
  expect(shellSummary("deploy", { summary: "Ship it" })).toBeUndefined();
});
