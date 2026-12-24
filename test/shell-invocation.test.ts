import { expect, test } from "bun:test";
import { shellInvocation } from "../src/shell-invocation.ts";
import { chooseShell, shellTool } from "../src/tools/shell.ts";

const powershell = { name: "powershell" as const, program: "pwsh" };

/** The script a PowerShell invocation runs: stdin carries its lines as single-quoted strings, so read them back. */
function scriptOf(stdin: string | undefined): string {
  const list = (stdin ?? "").slice((stdin ?? "").indexOf("@("));
  return [...list.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]!.replaceAll("''", "'")).join("\n");
}

async function runPowerShell(command: string): Promise<{ text: string; exitCode: unknown }> {
  const tool = shellTool({ cwd: process.cwd() }, chooseShell("powershell")!);
  const result = await tool.execute("call", { summary: "", command }, undefined);
  const text = result.content[0]!.type === "text" ? result.content[0]!.text : "";
  return { text, exitCode: (result.details as { exitCode?: unknown }).exitCode };
}

test("long PowerShell source is streamed on stdin, not exposed on the process command line", () => {
  const command = "Write-Output 'héllo'; " + "# long diagnostic command\n".repeat(500);
  const invocation = shellInvocation(powershell, command);
  expect(invocation.argv).toEqual(["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"]);
  expect(invocation.argv.join(" ")).not.toContain("diagnostic command");
  expect(scriptOf(invocation.stdin)).toContain(command);
});

test("every PowerShell command is streamed on stdin, including short commands", () => {
  const command = "Write-Output 'hello'";
  const invocation = shellInvocation(powershell, command);
  expect(invocation.argv).toEqual(["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"]);
  expect(invocation.argv.join(" ")).not.toContain(command);
  expect(scriptOf(invocation.stdin)).toContain(command);
});

test("the shell tool executes long PowerShell stdin with the same output and exit code", async () => {
  const tool = shellTool({ cwd: process.cwd() }, chooseShell("powershell")!);
  const command = "# long\n".repeat(500) + "Write-Output 'héllo'; [Console]::Error.WriteLine('warning'); exit 7";
  const result = await tool.execute("call", { summary: "", command }, undefined);
  const text = result.content[0]!.type === "text" ? result.content[0]!.text : "";
  expect(text).toStartWith("Exit code: 7");
  expect(text).toContain("héllo");
  expect(text).toContain("warning");
});

test("long PowerShell stdin preserves command-not-found exit failure", async () => {
  const tool = shellTool({ cwd: process.cwd() }, chooseShell("powershell")!);
  const command = "# long\n".repeat(500) + "qm-command-that-does-not-exist";
  const result = await tool.execute("call", { summary: "", command }, undefined);
  expect(result.details).toMatchObject({ exitCode: 1 });
  const text = result.content[0]!.type === "text" ? result.content[0]!.text : "";
  expect(text).toContain("not recognized");
});

test("bash keeps its normal -c command line and has no extra stdin", () => {
  const invocation = shellInvocation({ name: "bash", program: "bash" }, "printf hello");
  expect(invocation.argv).toEqual(["bash", "-c", "printf hello"]);
  expect(invocation.stdin).toBeUndefined();
});

// PowerShell reads `-Command -` like an interactive console: a statement spanning lines was skipped, with
// everything after it, and a `throw` did not stop the script. Both still exited 0.
test("a PowerShell block statement spanning lines runs, and so does what follows it", async () => {
  const { text, exitCode } = await runPowerShell("foreach ($i in 1..2) {\n  \"item $i\"\n}\nif ($false) {\n  'no'\n}\nelse {\n  'else ran'\n}\n'done'");
  expect(exitCode).toBe(0);
  expect(text).toContain("item 1");
  expect(text).toContain("item 2");
  expect(text).toContain("else ran");
  expect(text).toContain("done");
});

test("a PowerShell throw stops the script and fails it", async () => {
  const { text, exitCode } = await runPowerShell("throw 'stop here'\n'after'");
  expect(exitCode).toBe(1);
  expect(text).toContain("stop here");
  expect(text).not.toContain("after");
});

test("a here-string with blank lines reaches PowerShell whole", async () => {
  const { text } = await runPowerShell("$s = @'\nfirst\n\nthird\n'@\n$s.Split([char]10).Count");
  expect(text).toContain("3");
});

test("quotes in the command, curly ones included, reach PowerShell unchanged, and nothing is base64-encoded", async () => {
  const command = "'a''b'\n\"it’s ok\"\n'‘‘x’’'";
  expect(shellInvocation(powershell, command).stdin).not.toContain("Base64");
  const { text, exitCode } = await runPowerShell(command);
  expect(exitCode).toBe(0);
  expect(text).toContain("a'b");
  expect(text).toContain("it’s ok");
  expect(text).toContain("‘x’");
});

test("PowerShell runs named script blocks in order", async () => {
  const { text, exitCode } = await runPowerShell("begin { 'first' } process { 'middle' } end { 'last' }");
  expect(exitCode).toBe(0);
  expect(text).toMatch(/first\s+middle\s+last/);
});

test("a failed PowerShell cmdlet does not inherit a previous native failure's exit code", async () => {
  expect((await runPowerShell("cmd /c exit 4\nGet-Item ./qm-no-such-file")).exitCode).toBe(1);
  expect((await runPowerShell("Get-Item ./qm-no-such-file; cmd /c exit 4")).exitCode).toBe(4);
  expect((await runPowerShell("cmd /c exit 4; Write-Output $LASTEXITCODE")).text).toContain("4");
});

test("PowerShell reports a failing native command's own exit code", async () => {
  expect((await runPowerShell("cmd /c exit 4")).exitCode).toBe(4);
  expect((await runPowerShell("cmd /c exit 4\n'recovered'")).exitCode).toBe(0);
  expect((await runPowerShell("Get-Item ./qm-no-such-file")).exitCode).toBe(1);
  // A trailing backtick continues the line, but not across the blank line before the exit-code check.
  expect((await runPowerShell("cmd /c exit 4 `")).exitCode).toBe(4);
});
