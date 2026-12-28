import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discardSpareShells, shellInvocation, spareShell, startShell } from "../src/shell-invocation.ts";
import { chooseShell, shellTool } from "../src/tools/shell.ts";

// A spare PowerShell started after each command, so the next one does not wait about 400 ms for a start.

const shell = chooseShell("powershell")!;
const hasPowerShell = Boolean(Bun.which(shell.program));
const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "qm-spare-"));
  folders.push(made);
  return made;
};

afterEach(async () => {
  await discardSpareShells();
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

/** The spare once it has been started (it starts just after a command does). */
async function spare() {
  for (let i = 0; i < 100 && !(await spareShell()); i++) await Bun.sleep(10);
  return spareShell();
}

const run = async (cwd: string, command: string) => {
  const child = await startShell(shellInvocation(shell, command), cwd);
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { pid: child.pid, out: out.trim().replaceAll("\r\n", "\n"), err, code };
};

test.skipIf(!hasPowerShell)("each command runs in the spare left by the one before, never two in one process", async () => {
  const cwd = folder();
  const first = await run(cwd, "Write-Output one");
  expect(first).toMatchObject({ out: "one", code: 0 });
  const waiting = (await spare())!;
  expect(waiting.pid).not.toBe(first.pid);
  // A multi-line script with a failure, in the spare: the same result as in a fresh process.
  const second = await run(cwd, "foreach ($n in 1..2) {\n  Write-Output $n\n}\nexit 3");
  expect(second).toMatchObject({ pid: waiting.pid, out: "1\n2", code: 3 });
  const next = (await spare())!;
  expect(next.pid).not.toBe(waiting.pid);
  // The preamble ran in the spare: progress is silent and output is UTF-8.
  expect(await run(cwd, "Write-Output $ProgressPreference; Write-Output 'é'")).toMatchObject({ pid: next.pid, out: "SilentlyContinue\né" });
});

test.skipIf(!hasPowerShell)("in the spare a command runs in its own folder, for PowerShell, .NET and the programs it starts", async () => {
  const one = folder();
  const two = folder();
  writeFileSync(join(two, "here.txt"), "two");
  await run(one, "Write-Output one");
  const waiting = (await spare())!;
  const result = await run(two, "(Get-Location).Path; [Environment]::CurrentDirectory; [IO.File]::ReadAllText('here.txt'); cmd /c cd");
  expect(result.pid).toBe(waiting.pid);
  const lines = result.out.split("\n").map((line) => line.toLowerCase());
  expect(lines).toEqual([two.toLowerCase(), two.toLowerCase(), "two", two.toLowerCase()]);
});

test.skipIf(!hasPowerShell)("a spare holds no session folder, and a folder that is gone fails to start as without one", async () => {
  const cwd = folder();
  const sub = join(cwd, "sub");
  mkdirSync(sub);
  await run(sub, "Write-Output one");
  const waiting = (await spare())!;
  // Removable while the spare waits.
  rmSync(sub, { recursive: true });
  expect(await startShell(shellInvocation(shell, "Write-Output x"), sub).then(() => "started", () => "refused")).toBe("refused");
  // Not used for it: stopped.
  expect(await Promise.race([waiting.exited.then(() => "exited"), Bun.sleep(5000).then(() => "running")])).toBe("exited");
});

test.skipIf(!hasPowerShell)("a spare started in another environment is stopped, not used", async () => {
  const cwd = folder();
  await run(cwd, "Write-Output one");
  const waiting = (await spare())!;
  process.env.QM_SPARE_TEST = "changed";
  try {
    const fresh = await run(cwd, "Write-Output $env:QM_SPARE_TEST");
    expect(fresh.out).toBe("changed");
    expect(fresh.pid).not.toBe(waiting.pid);
    await waiting.exited;
  } finally {
    delete process.env.QM_SPARE_TEST;
  }
});

test.skipIf(!hasPowerShell || process.platform !== "win32")("child shells find Bun without replacing the inherited PATH or an existing Bun", async () => {
  const cwd = folder();
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "bun.exe"), "");
  const original = process.env.PATH!;
  const install = process.env.BUN_INSTALL;
  try {
    process.env.BUN_INSTALL = cwd;
    process.env.PATH = [join(process.env.SystemRoot!, "System32"), join(Bun.which(shell.program)!, "..")].join(";");
    const inherited = process.env.PATH;
    const locate = "(Get-Command bun).Source";
    expect((await run(cwd, locate)).out).toBe(join(bin, "bun.exe"));
    expect(process.env.PATH).toBe(inherited);
    const first = folder();
    writeFileSync(join(first, "bun.exe"), "");
    process.env.PATH = first + ";" + inherited;
    expect((await run(cwd, locate)).out).toBe(join(first, "bun.exe"));
  } finally {
    process.env.PATH = original;
    if (install === undefined) delete process.env.BUN_INSTALL;
    else process.env.BUN_INSTALL = install;
  }
});

test.skipIf(!hasPowerShell)("discarding stops the spare", async () => {
  await run(folder(), "Write-Output one");
  const waiting = (await spare())!;
  await discardSpareShells();
  expect(await spareShell()).toBeUndefined();
  expect(await Promise.race([waiting.exited.then(() => "exited"), Bun.sleep(5000).then(() => "running")])).toBe("exited");
});

test.skipIf(!hasPowerShell)("the shell tool's commands use the spare", async () => {
  const cwd = folder();
  const tool = shellTool({ cwd }, shell);
  await tool.execute("a", { summary: "", command: "Write-Output first" });
  const waiting = (await spare())!;
  const result = await tool.execute("b", { summary: "", command: "Write-Output $PID" });
  expect((result.content[0] as { text: string }).text).toContain(String(waiting.pid));
});
