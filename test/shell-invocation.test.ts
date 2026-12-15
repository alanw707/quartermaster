import { expect, test } from "bun:test";
import { shellInvocation } from "../src/shell-invocation.ts";
import { chooseShell, shellTool } from "../src/tools/shell.ts";

const powershell = { name: "powershell" as const, program: "pwsh" };

test("long PowerShell source is streamed on stdin, not exposed on the process command line", () => {
  const command = "Write-Output 'héllo'; " + "# long diagnostic command\n".repeat(500);
  const invocation = shellInvocation(powershell, command);
  expect(invocation.argv).toEqual(["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"]);
  expect(invocation.argv.join(" ")).not.toContain("diagnostic command");
  expect(invocation.stdin).toContain(command);
});

test("every PowerShell command is streamed on stdin, including short commands", () => {
  const command = "Write-Output 'hello'";
  const invocation = shellInvocation(powershell, command);
  expect(invocation.argv).toEqual(["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"]);
  expect(invocation.argv.join(" ")).not.toContain(command);
  expect(invocation.stdin).toContain(command);
});

test("the shell tool executes long PowerShell stdin with the same output and exit code", async () => {
  const tool = shellTool({ cwd: process.cwd() }, chooseShell("powershell")!);
  const command = "# long\n".repeat(500) + "Write-Output 'héllo'; [Console]::Error.WriteLine('warning'); exit 7";
  const result = await tool.execute("call", { command }, undefined);
  const text = result.content[0]!.type === "text" ? result.content[0]!.text : "";
  expect(text).toStartWith("Exit code: 7");
  expect(text).toContain("héllo");
  expect(text).toContain("warning");
});

test("long PowerShell stdin preserves command-not-found exit failure", async () => {
  const tool = shellTool({ cwd: process.cwd() }, chooseShell("powershell")!);
  const command = "# long\n".repeat(500) + "qm-command-that-does-not-exist";
  const result = await tool.execute("call", { command }, undefined);
  expect(result.details).toMatchObject({ exitCode: 1 });
  const text = result.content[0]!.type === "text" ? result.content[0]!.text : "";
  expect(text).toContain("not recognized");
});

test("bash keeps its normal -c command line and has no extra stdin", () => {
  const invocation = shellInvocation({ name: "bash", program: "bash" }, "printf hello");
  expect(invocation.argv).toEqual(["bash", "-c", "printf hello"]);
  expect(invocation.stdin).toBeUndefined();
});
