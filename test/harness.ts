import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readEvents, readRecord, type SessionEvent } from "../src/record.ts";
import { checkRecord } from "../src/rebuild-check.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

/**
 * Open every finished turn's "Worked for" line on the page (ADR-0017), so the
 * tool cards, thinking and earlier replies folded inside are visible to click
 * and wait on. Call it after the turn has ended: a turn that finishes later
 * folds again. Sets `open` directly rather than clicking, so it cannot race a
 * turn finishing mid-click. Takes anything with `evaluate`, as a Playwright page does.
 */
export async function openTurns(page: { evaluate(script: string): Promise<unknown> }): Promise<void> {
  await page.evaluate(`document.querySelectorAll("details.worked").forEach((d) => { d.open = true; })`);
}

/** How `eventually` waits: for at most `timeout` ms, asking every `interval` ms; `state` says what the timeout reports. */
export type EventuallyOptions = { timeout?: number; interval?: number; state?: () => unknown };

/**
 * Wait until `check` gives a truthy value, and return it. A check that throws
 * (an `expect` that does not hold yet) is asked again. On timeout the error
 * names `what` and the last state seen: `state()` when given, else the last
 * value `check` gave or the error it last threw. Use it instead of a fixed
 * sleep wherever the thing waited for can be observed.
 */
export async function eventually<T>(what: string, check: () => T | Promise<T>, options: EventuallyOptions = {}): Promise<NonNullable<T>> {
  const { timeout = 10_000, interval = 20 } = options;
  const deadline = Date.now() + timeout;
  let last: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value) return value as NonNullable<T>;
      last = value;
    } catch (error) {
      last = error;
    }
    if (Date.now() >= deadline) break;
    await Bun.sleep(interval);
  }
  let state = options.state ? options.state() : last;
  if (state instanceof Error) state = state.message;
  else if (typeof state !== "string") {
    try {
      state = JSON.stringify(state) ?? String(state);
    } catch {
      state = String(state);
    }
  }
  throw new Error(`timed out after ${timeout} ms waiting for ${what}; last state:\n${state}`);
}

/** Wait until the text `read` gives (a child's output so far) includes `wanted`; the timeout reports the text. */
export function eventuallyShows(read: () => string, wanted: string, timeout = 15_000): Promise<boolean> {
  return eventually(JSON.stringify(wanted), () => read().includes(wanted), { timeout, state: read });
}

/**
 * Wait until the clock is in a later second than now: for ids and times kept
 * to the second (an eval run's id), so the next one sorts after the last.
 */
export async function nextSecond(): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await eventually("the next second", () => Math.floor(Date.now() / 1000) > now, { timeout: 2_000, interval: 10 });
}

/**
 * Date the running marks under `home` back a minute, as a qm that ran a while
 * leaves them. A test's qm lives a few seconds before it is killed, and the
 * mark allows 10 s for the gap between a process's start and the start it
 * reads for itself: once the dead qm's pid is handed to a new process (soon,
 * on a busy machine), that process started within those 10 s and reads as
 * the qm still running, so the session is not offered for recovery.
 */
export function ageRunningMarks(home: string, byMs = 60_000): void {
  const dir = join(home, "sessions");
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".running"))) {
    const path = join(dir, name);
    const mark = JSON.parse(readFileSync(path, "utf8"));
    if (typeof mark.startedAt === "number") writeFileSync(path, JSON.stringify({ ...mark, startedAt: mark.startedAt - byMs }) + "\n");
  }
}

/**
 * Kill a process the way a crash does: it first, alone, so it cannot record
 * anything its children do as they die, then everything it started, so no
 * child (a shell, a warm spare PowerShell) outlives the test and holds its
 * folder. `taskkill /T` kills a tree in no fixed order, which let qm record
 * the result of a shell killed a moment before it. On Windows the children
 * are found after the kill by the parent id they keep, counting only those
 * started after their parent (a stale parent id can name a reused pid). They are
 * looked for before the kill as well: the shell host ends by itself once qm has
 * gone, and what it had started could then not be traced to qm.
 */
export async function crashProcess(child: { pid: number; exited: Promise<number> }): Promise<void> {
  if (process.platform !== "win32") {
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {}
    await child.exited;
    return;
  }
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$root = ${child.pid}
$born = @{}
$self = Get-CimInstance Win32_Process -Filter "ProcessId = $root" -Property ProcessId,CreationDate
if (-not $self) { exit 0 }
$born[[int]$root] = $self.CreationDate
function Find-Children {
  do {
    $added = 0
    foreach ($p in Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate) {
      $id = [int]$p.ProcessId; $parent = [int]$p.ParentProcessId
      if (-not $born.ContainsKey($id) -and $born.ContainsKey($parent) -and $p.CreationDate -ge $born[$parent]) { $born[$id] = $p.CreationDate; $added++ }
    }
  } while ($added)
}
Find-Children
Stop-Process -Id $root -Force
Wait-Process -Id $root -Timeout 10
Find-Children
$rest = @($born.Keys | Where-Object { $_ -ne $root })
if ($rest.Count) { Stop-Process -Id $rest -Force; Wait-Process -Id $rest -Timeout 10 }
exit 0
`;
  const killer = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 30_000 });
  const [code, error] = await Promise.all([killer.exited, new Response(killer.stderr).text()]);
  if (code !== 0) throw new Error(`could not kill process ${child.pid} (exit ${code}): ${error}`);
  await child.exited;
}

/**
 * The built-in Handoff drafting instruction as records name it: its source
 * and the expected SHA-256 of its text. Update this pin when intentionally
 * editing `prompts/HANDOFF.md`.
 */
export const BUILTIN_HANDOFF_INSTRUCTION = {
  source: "builtin",
  hash: "sha256:38779c75e9c43b3eb36aecce0b2d4537fccae6dd76505e2ff7923a267cb35112",
};

/** A throwaway Quartermaster home and working folder for one test. */
export type Sandbox = {
  home: string;
  work: string;
  /** Stands for the user's `~/.agents/` (`QM_AGENTS_HOME`), so no test reads the real one. */
  agents: string;
  /** The default project folder (`QM_PROJECT_HOME`), made only when a session starts in it. */
  projects: string;
  /** Start `qm` with these arguments; stdin stays open until closed. */
  spawn(args: string[], env?: Record<string, string>): ReturnType<typeof spawnQm>;
  /** Run `qm` to completion with the given stdin text. */
  run(args: string[], stdin?: string, env?: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Events of every session record, oldest session first. */
  records(): SessionEvent[][];
  recordFiles(): string[];
  /**
   * Leave this sandbox's records out of the rebuild check at cleanup, saying
   * why: only for a test that breaks a record on purpose or writes one by hand.
   */
  skipRebuildCheck(why: string): void;
  /**
   * Remove the sandbox. First, every record in it must pass the hash check
   * and the per-message rebuild check (ADR-0013), so every test that makes a
   * record runs both; a record that fails throws here, naming the request.
   */
  cleanup(): void;
};

function spawnQm(args: string[], cwd: string, env: Record<string, string>) {
  // QM_CLI lets the same tests drive a compiled executable (ticket 12).
  // Made absolute because the child starts in the sandbox's working folder.
  const cmd = process.env.QM_CLI ? [resolve(process.env.QM_CLI), ...args] : [process.execPath, "run", CLI, ...args];
  // A test core is not hosted by the desktop that launched the suite.
  const { QM_APP_PID, QM_WINDOW_GRAPHICS, QM_INSTALL, QM_INSTALL_VERSION, QM_INSTALL_PREFIX,
    QM_INSTALL_LAUNCHER, QM_INSTALL_NODE, ...base } = process.env;
  return Bun.spawn(cmd, { cwd, env: { ...base, ...env }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
}

/**
 * Remove a folder, trying again for a short while when Windows says it is
 * busy: a process that has just ended can hold a file in it for a moment.
 */
function removeFolder(path: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY")) throw error;
      Bun.sleepSync(100);
    }
  }
}

/**
 * Every record passes the hash check and the per-message rebuild check
 * (ADR-0013); throws naming each request that does not. A record whose last
 * line is still being written is read as `readEvents` reads it.
 */
export function checkRecords(files: readonly string[]): void {
  const failed: string[] = [];
  for (const file of files) {
    if (!file.endsWith(".jsonl")) continue;
    let events: SessionEvent[];
    try {
      events = readRecord(file, () => {});
    } catch (error) {
      failed.push(`${file}: cannot be read: ${(error as Error).message}`);
      continue;
    }
    for (const { index, reason } of checkRecord(events)) failed.push(`${file}: request ${index}: ${reason}`);
  }
  if (failed.length > 0) throw new Error(`the rebuild check failed (ADR-0013):\n${failed.join("\n")}`);
}

/** Set the user's permission level: the app offers no choice of one (ADR-0032), so a test that needs another sets it here, before its form opens. */
export function setPermissionLevel(box: Pick<Sandbox, "home">, level: "ask" | "allow-edits" | "yolo"): void {
  const file = join(box.home, "config.json");
  mkdirSync(box.home, { recursive: true });
  const config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  writeFileSync(file, JSON.stringify({ ...config, permissionLevel: level }));
}

export function sandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), "qm-test-"));
  const home = join(root, "home");
  const work = join(root, "work");
  const agents = join(root, "agents");
  const projects = join(root, "projects");
  mkdirSync(work, { recursive: true });
  const recordFiles = () => {
    try {
      return readdirSync(join(home, "sessions")).filter((f) => f.endsWith(".jsonl")).map((f) => join(home, "sessions", f));
    } catch {
      return [];
    }
  };
  const spawn = (args: string[], env: Record<string, string> = {}) => spawnQm(args, work, {
    QM_HOME: home,
    QM_AGENTS_HOME: agents,
    QM_COPILOT_HOME: join(root, "copilot"),
    QM_PI_HOME: join(root, "pi"),
    QM_PROJECT_HOME: projects,
    ...env,
  });
  /** Why this sandbox's records are not checked at cleanup; undefined when they are. */
  let skipped: string | undefined;
  return {
    home,
    work,
    agents,
    projects,
    spawn,
    async run(args, stdin = "", env = {}) {
      const child = spawn(args, env);
      child.stdin.write(stdin);
      child.stdin.end();
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { code, stdout, stderr };
    },
    recordFiles,
    records: () => recordFiles().map(readEvents),
    skipRebuildCheck(why) {
      skipped = why;
    },
    cleanup() {
      try {
        if (skipped === undefined) checkRecords(recordFiles());
      } finally {
        removeFolder(root);
      }
    },
  };
}

/** The line `qm serve` prints on stdout when it is listening. */
export type ServeAddress = {
  /** The core's origin, for example `http://127.0.0.1:53117`. */
  address: string;
  /** The address the window opens: the page, with the token in its fragment. */
  open: string;
};

/** A running `qm serve`, started by `serve()`. */
export type Served = ServeAddress & {
  token: string;
  child: ReturnType<Sandbox["spawn"]>;
  /** A request to the core with the bearer token, at a path such as `/api/sessions`. */
  api(path: string, init?: RequestInit): Promise<Response>;
  /** `api` and the body as JSON, failing on any status other than 200. */
  json(path: string): Promise<any>;
  /** Close stdin, as the app does on exit, and wait for the process to end. Returns its exit code. */
  stop(): Promise<number>;
};

/**
 * Start `qm serve` in a sandbox with a known token and read its address line.
 * Every serve test and the Playwright tests start the core this way.
 */
export async function serve(box: Sandbox, env: Record<string, string> = {}, token = "test-token-0123456789"): Promise<Served> {
  const child = box.spawn(["serve"], { QM_SERVE_TOKEN: token, ...env });
  const reader = child.stdout.getReader();
  let buffered = "";
  while (!buffered.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) {
      const stderr = await new Response(child.stderr).text();
      throw new Error(`qm serve ended before printing its address: ${buffered}${stderr}`);
    }
    buffered += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const line = JSON.parse(buffered.slice(0, buffered.indexOf("\n"))) as ServeAddress;
  const api = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
    return fetch(line.address + path, { ...init, headers });
  };
  return {
    ...line,
    token,
    child,
    api,
    async json(path) {
      const response = await api(path);
      const body = await response.text();
      if (response.status !== 200) throw new Error(`${path}: ${response.status} ${body}`);
      return JSON.parse(body);
    },
    async stop() {
      child.stdin.end();
      return child.exited;
    },
  };
}
