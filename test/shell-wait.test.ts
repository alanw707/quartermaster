/**
 * The shell tool always comes back: when a process the command started keeps
 * the output open after the shell has exited, and when the command never ends.
 * Both used to leave a turn "Working" for good, until the developer interrupted.
 */
import { expect, test } from "bun:test";
import { chooseShell, shellTool } from "../src/tools/shell.ts";

const shell = chooseShell("powershell")!;
const text = (result: any): string => result.content[0].text;
/** A child that outlives the shell and inherits its output pipes. */
const LINGER = "Start-Process -NoNewWindow node -ArgumentList '-e','setTimeout(()=>{},15000)'";

test("a command that leaves a process running returns once the shell exits, and says the process is still there", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell);
  const started = Date.now();
  const result = await tool.execute("call", { command: `${LINGER}; 'shell done'` }, undefined);
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(text(result)).toStartWith("Exit code: 0");
  expect(text(result)).toContain("shell done");
  expect(text(result)).toContain("still running and holds the output open");
});

test("a command still running at its timeout is stopped, and the error carries the output so far", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell);
  const started = Date.now();
  const failure = await tool.execute("call", { command: "'started'; Start-Sleep 60", timeout: 2 }, undefined).catch((error) => error);
  expect(Date.now() - started).toBeLessThan(15_000);
  expect(failure).toBeInstanceOf(Error);
  expect(failure.message).toContain("still running after 2 seconds, its timeout");
  expect(failure.message).toContain("started");
});

test("with no timeout in the call, the default applies", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell, { defaultTimeoutMs: 1500 });
  const failure = await tool.execute("call", { command: "Start-Sleep 60" }, undefined).catch((error) => error);
  expect(failure.message).toContain("still running after 1500 ms, its timeout");
});

test("a command that ends by itself is reported as before, with no note", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell);
  const result = await tool.execute("call", { command: "'out'; [Console]::Error.WriteLine('err'); exit 3" }, undefined);
  expect(text(result)).toStartWith("Exit code: 3");
  expect(text(result)).toContain("out");
  expect(text(result)).toContain("[stderr]");
  expect(text(result)).not.toContain("still running");
  expect((result as any).details.exitCode).toBe(3);
});
