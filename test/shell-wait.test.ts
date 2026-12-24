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
  const result = await tool.execute("call", { summary: "", command: `${LINGER}; 'shell done'` }, undefined);
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(text(result)).toStartWith("Exit code: 0");
  expect(text(result)).toContain("shell done");
  expect(text(result)).toContain("still running and holds the output open");
});

/** A child that outlives the shell, inherits its output pipes and never stops printing. */
const CHATTER = "Start-Process -NoNewWindow node -ArgumentList '-e','setInterval(()=>console.log(1),50);setTimeout(()=>{},30000)'";

test("a process left running that never stops printing does not hold the tool: it returns after a bounded wait", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell, { settleMs: 300, maxSettleMs: 1500 });
  const started = Date.now();
  const result = await tool.execute("call", { summary: "", command: `${CHATTER}; 'shell done'` }, undefined);
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(text(result)).toStartWith("Exit code: 0");
  expect(text(result)).toContain("still running and holds the output open");
});

test("an interrupt while waiting on a process left running ends the wait at once", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell, { settleMs: 300, maxSettleMs: 60_000 });
  const controller = new AbortController();
  const started = Date.now();
  // Late enough that the shell has exited by then, even where PowerShell starts slowly.
  setTimeout(() => controller.abort(), 10_000);
  // The command itself ran to its end, so its result is given, not an error saying it was stopped.
  const result = await tool.execute("call", { summary: "", command: `${CHATTER}; 'shell done'` }, controller.signal);
  expect(Date.now() - started).toBeLessThan(20_000);
  expect(text(result)).toStartWith("Exit code: 0");
  expect(text(result)).toContain("still running and holds the output open");
});

test("a command that exits in time is not reported as timed out, however long a process it left keeps printing", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell, { defaultTimeoutMs: 10_000, settleMs: 300, maxSettleMs: 12_000 });
  const result = await tool.execute("call", { summary: "", command: `${CHATTER}; 'shell done'` }, undefined);
  expect(text(result)).toStartWith("Exit code: 0");
});

test("while a command runs, what it has printed so far is given to whoever watches, before its result", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell);
  const seen: { at: number; text: string }[] = [];
  const started = Date.now();
  const result = await tool.execute("call", { summary: "", command: "'first line'; Start-Sleep 3; 'second line'" }, undefined, (partial) => {
    seen.push({ at: Date.now() - started, text: (partial.content[0] as { text: string }).text });
  });
  const done = Date.now() - started;
  expect(seen.length).toBeGreaterThan(0);
  // Told while the command still slept, with only what had been printed by then.
  expect(seen[0]!.text).toContain("first line");
  expect(seen[0]!.text).not.toContain("second line");
  expect(seen[0]!.at).toBeLessThan(done - 1500);
  expect(text(result)).toContain("first line");
  expect(text(result)).toContain("second line");
});

test("a command still running at its timeout is stopped, and the error carries the output so far", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell);
  const started = Date.now();
  const failure = await tool.execute("call", { summary: "", command: "'started'; Start-Sleep 60", timeout: 2 }, undefined).catch((error) => error);
  expect(Date.now() - started).toBeLessThan(15_000);
  expect(failure).toBeInstanceOf(Error);
  expect(failure.message).toContain("still running after 2 seconds, its timeout");
  expect(failure.message).toContain("started");
});

test("with no timeout in the call, the default applies", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell, { defaultTimeoutMs: 1500 });
  const failure = await tool.execute("call", { summary: "", command: "Start-Sleep 60" }, undefined).catch((error) => error);
  expect(failure.message).toContain("still running after 1500 ms, its timeout");
});

test("a command that ends by itself is reported as before, with no note", async () => {
  const tool = shellTool({ cwd: process.cwd() }, shell);
  const result = await tool.execute("call", { summary: "", command: "'out'; [Console]::Error.WriteLine('err'); exit 3" }, undefined);
  expect(text(result)).toStartWith("Exit code: 3");
  expect(text(result)).toContain("out");
  expect(text(result)).toContain("[stderr]");
  expect(text(result)).not.toContain("still running");
  expect((result as any).details.exitCode).toBe(3);
});
