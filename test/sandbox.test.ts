import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox as makeBox, type Sandbox } from "./harness.ts";
import { looksRefused,closeFolder, neverOpened, openedFolders, openFor } from "../src/sandbox.ts";
import { discardSpareShells, shellInvocation, startShell } from "../src/shell-invocation.ts";
import { chooseShell } from "../src/tools/shell.ts";
import { projectSettingProblem, DEFAULT_SETTINGS } from "../src/settings.ts";

/** Commands kept inside the project by Windows itself (ADR-0035): real commands, trying to get out. */
let box: Sandbox;
let fake: FakeProvider;
let outside: string;
const home = process.env.QM_HOME;
beforeEach(async () => {
  box = makeBox();
  fake = startFakeProvider();
  outside = join(dirname(box.work), "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "kept.txt"), "kept");
  process.env.QM_HOME = box.home;
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
});
afterEach(async () => {
  await discardSpareShells();
  if (home === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = home;
  await fake.stop();
  box.cleanup();
});

const settings = (extra: object) => writeFileSync(join(box.home, "config.json"), JSON.stringify(extra));
/** Run commands in one session, one after another; each one's result as the model reads it. */
async function commands(...list: string[]): Promise<string[]> {
  fake.script(...list.map((command, n) => ({ chunks: [], toolUse: { id: `s${n}`, name: "shell", input: { command } } })), { chunks: ["Done."] });
  const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"], "go\n", { QM_ANTHROPIC_BASE_URL: fake.url });
  if (result.code !== 0) throw new Error(result.stderr);
  return (box.records()[0]! as any[]).filter((e) => e.type === "tool_result").map((e) => e.message.content[0].text as string);
}
/** One command in the sandbox, without a session. */
async function direct(command: string, cwd = box.work): Promise<{ code: number; text: string }> {
  const child = await startShell(shellInvocation({ ...chooseShell("powershell")!, sandbox: true }, command), cwd);
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, text: out + err };
}

test("sandboxed, a session's commands write in the project and nowhere else, and still read and start programs", async () => {
  settings({ sandbox: true });
  const kept = join(outside, "kept.txt");
  const [inside, out, gone, registry, read, piped, temp] = await commands(
    "Set-Content made.txt hi; Get-Content made.txt",
    `Set-Content '${join(outside, "made.txt")}' no`,
    `Remove-Item '${kept}'`,
    "reg add HKCU\\Software\\QmSandboxTest /f",
    `Get-Content '${kept}'`,
    `& '${process.execPath}' -e "console.log(Bun.spawnSync(['cmd', '/c', 'echo child']).stdout.toString())"`,
    "Set-Content $env:TEMP\\t.txt temporary; Get-Content $env:TEMP\\t.txt",
  );
  expect(inside).toContain("hi");
  expect(existsSync(join(box.work, "made.txt"))).toBe(true);
  for (const refused of [out!, gone!, registry!]) {
    expect(refused).toMatch(/denied/i);
    // The model is told why, so it does not look for a way round.
    expect(refused).toContain("Commands in this session are sandboxed");
  }
  expect(existsSync(join(outside, "made.txt"))).toBe(false);
  expect(readFileSync(kept, "utf8")).toBe("kept");
  expect(read).toContain("kept");
  expect(piped).toContain("child");
  expect(temp).toContain("temporary");
  expect(existsSync(join(box.home, "sandbox", "temp", "t.txt"))).toBe(true);
}, 90_000);

test("a Git hook writes nothing outside either; where it cannot start, the commit fails and says why", async () => {
  Bun.spawnSync(["git", "init", "-q"], { cwd: box.work });
  const escaped = join(outside, "hook.txt");
  writeFileSync(join(box.work, ".git", "hooks", "pre-commit"), `#!/bin/sh\necho x > '${escaped.replaceAll("\\", "/")}'\nexit 0\n`);
  settings({ sandbox: true });
  const [made, log] = await commands("git -c user.name=t -c user.email=t@example.com commit --allow-empty -m one", "git log --oneline");
  expect(existsSync(escaped)).toBe(false);
  // Whether Git's own shell starts in the sandbox depends on the computer: on some, Windows refuses it memory it shares.
  if (made!.includes("Exit code: 0")) return expect(log).toContain("one");
  expect(made).toContain("Git hooks may not run");
  expect(log).not.toContain("one");
}, 60_000);

test("each way Windows words a refusal is known as one", () => {
  // As Git's own shell says it, when Windows refuses it the memory its programs share.
  expect(looksRefused("sh.exe: *** fatal error - CreateFileMapping S-1-5-21-1.1, Win32 error 5.  Terminating.")).toBe(true);
  expect(looksRefused("Access to the path is denied.")).toBe(true);
  expect(looksRefused("fatal error, Win32 error 53")).toBe(false);
});

test("off by default: the same command goes through, and no folder is touched", async () => {
  const [out] = await commands(`Set-Content '${join(outside, "made.txt")}' yes; Get-Content '${join(outside, "made.txt")}'`);
  expect(out).toContain("yes");
  expect(openedFolders()).toEqual([]);
}, 60_000);

test("a commit from a worktree goes through: the git folder it writes to is opened too", async () => {
  const git = (cwd: string, ...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };
  const tree = join(dirname(box.work), "tree");
  git(box.work, "init", "-q");
  git(box.work, "commit", "-q", "--allow-empty", "-m", "one");
  git(box.work, "worktree", "add", "-q", tree);
  const made = await direct("Set-Content a.txt hi; git add -A; git -c user.name=t -c user.email=t@example.com commit -qm two; exit $LASTEXITCODE", tree);
  expect(made).toEqual({ code: 0, text: "" });
  expect(git(tree, "log", "--format=%s")).toBe("two\none");
  // The repository's own files were not opened with it.
  expect((await direct(`Set-Content '${join(box.work, "no.txt")}' x`, tree)).code).not.toBe(0);
}, 60_000);

test("a folder that holds what the sandbox keeps is never opened, and the command is not run", async () => {
  for (const folder of ["C:\\", homedir(), dirname(homedir()), process.env.SystemRoot!, join(process.env.SystemRoot!, "Temp"), box.home, dirname(box.home)]) expect(neverOpened(folder)).toBeString();
  expect(neverOpened(box.work)).toBeUndefined();
  const holder = dirname(box.home);
  const failed = await direct("Set-Content ran.txt x", holder).then(() => "ran", (error: Error) => error.message);
  expect(failed).toContain("The sandbox cannot be used in");
  expect(existsSync(join(holder, "ran.txt"))).toBe(false);
}, 60_000);

test("a folder is set up once, again when it is made anew, and can be closed", async () => {
  await openFor(box.work);
  expect(openedFolders().map((each) => each.folder)).toEqual([join(box.home, "sandbox"), box.work]);
  // What was there before, and what comes later, are both open.
  mkdirSync(join(box.work, "deep", "er"), { recursive: true });
  expect((await direct("Set-Content deep\\er\\a.txt x")).code).toBe(0);
  expect(await closeFolder(box.work)).toBe(true);
  expect(await closeFolder(box.work)).toBe(false);
  expect(openedFolders().map((each) => each.folder)).toEqual([join(box.home, "sandbox")]);
  // From another folder it is outside, and closed again.
  const other = join(dirname(box.work), "other");
  mkdirSync(other);
  expect((await direct(`Set-Content '${join(box.work, "deep", "er", "b.txt")}' x`, other)).code).not.toBe(0);
}, 60_000);

test("a project cannot switch it, and Git Bash is refused with it", async () => {
  expect(projectSettingProblem(DEFAULT_SETTINGS, "sandbox", false)).toContain("Choose the sandbox in your user settings");
  settings({ sandbox: true, shell: "bash" });
  if (!chooseShell("bash")) return;
  await expect(commands("echo hi")).rejects.toThrow(/Git Bash cannot run in/);
  expect(fake.requests).toHaveLength(0);
}, 30_000);
