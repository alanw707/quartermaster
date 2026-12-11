/**
 * The running mark names a process by its id and when it started. A process
 * id alone is reused: after a reboot, a crashed qm's id can belong to any
 * program, and the session would read as running until that program exits.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markRunning, runningIn, runningMarkPath } from "../src/running-mark.ts";

let home: string;
let before: string | undefined;
let other: ReturnType<typeof Bun.spawn> | undefined;

beforeEach(() => {
  before = process.env.QM_HOME;
  home = mkdtempSync(join(tmpdir(), "qm-mark-"));
  process.env.QM_HOME = home;
  mkdirSync(join(home, "sessions"), { recursive: true });
});

afterEach(() => {
  other?.kill();
  other = undefined;
  if (before === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = before;
  rmSync(home, { recursive: true, force: true });
});

const write = (id: string, mark: object) => writeFileSync(runningMarkPath(id), JSON.stringify(mark) + "\n");
/** Another live process, standing for whatever program got the id a crashed qm had. */
function someProcess(): number {
  other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], { stdout: "ignore", stderr: "ignore" });
  return other.pid;
}

test("a mark this process writes names it, with when it started", () => {
  markRunning("mine");
  const mark = JSON.parse(readFileSync(runningMarkPath("mine"), "utf8"));
  expect(mark.pid).toBe(process.pid);
  expect(Math.abs(Date.now() - process.uptime() * 1000 - mark.startedAt)).toBeLessThan(2000);
  expect(runningIn("mine")).toBe(process.pid);
});

const onWindows = test.skipIf(process.platform !== "win32");

onWindows("a live process with the mark's id that started at another time is not the holder", () => {
  const pid = someProcess();
  // The qm that wrote the mark started a day ago; the process with its id now started just now.
  write("reused", { pid, startedAt: Date.now() - 24 * 60 * 60 * 1000 });
  expect(runningIn("reused")).toBeUndefined();
});

test("a live process that started when the mark says is the holder", () => {
  const pid = someProcess();
  write("held", { pid, startedAt: Date.now() });
  expect(runningIn("held")).toBe(pid);
});

test("a start time looked up before the mark's process began is not used for it; one looked up since is kept", () => {
  const pid = someProcess();
  const day = 24 * 60 * 60 * 1000;
  let asked = 0;
  // What the system says of the id: first some long-lived program has it, then a qm that has just started.
  let answer = Date.now() - day;
  const ask = () => (asked++, answer);

  write("stale", { pid, startedAt: Date.now() - 2 * day });
  expect(runningIn("stale", ask)).toBeUndefined();
  expect(runningIn("stale", ask)).toBeUndefined();
  expect(asked).toBe(1);

  // The id passes to a qm, which marks its session: the start kept from before is the other program's.
  answer = Date.now();
  write("fresh", { pid, startedAt: answer });
  expect(runningIn("fresh", ask)).toBe(pid);
  expect(asked).toBe(2);
});

test("this process's own id in a mark from an earlier process is not the holder", () => {
  write("earlier", { pid: process.pid, startedAt: Date.now() - 24 * 60 * 60 * 1000 });
  expect(runningIn("earlier")).toBeUndefined();
});

test("a mark with no start time, from a version before it, is judged by the process id alone", () => {
  write("old", { pid: someProcess() });
  expect(runningIn("old")).toBeDefined();
});
