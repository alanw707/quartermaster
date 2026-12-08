import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readEvents, type SessionEvent } from "../src/record.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

/** A throwaway Quartermaster home and working folder for one test. */
export type Sandbox = {
  home: string;
  work: string;
  /** Start `qm` with these arguments; stdin stays open until closed. */
  spawn(args: string[], env?: Record<string, string>): ReturnType<typeof spawnQm>;
  /** Run `qm` to completion with the given stdin text. */
  run(args: string[], stdin?: string, env?: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Events of every session record, oldest session first. */
  records(): SessionEvent[][];
  recordFiles(): string[];
  cleanup(): void;
};

function spawnQm(args: string[], cwd: string, env: Record<string, string>) {
  // QM_CLI lets the same tests drive a compiled executable (ticket 12).
  // Made absolute because the child starts in the sandbox's working folder.
  const cmd = process.env.QM_CLI ? [resolve(process.env.QM_CLI), ...args] : [process.execPath, "run", CLI, ...args];
  return Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
}

export function sandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), "qm-test-"));
  const home = join(root, "home");
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const recordFiles = () => {
    try {
      return readdirSync(join(home, "sessions")).map((f) => join(home, "sessions", f));
    } catch {
      return [];
    }
  };
  const spawn = (args: string[], env: Record<string, string> = {}) => spawnQm(args, work, { QM_HOME: home, ...env });
  return {
    home,
    work,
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
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
