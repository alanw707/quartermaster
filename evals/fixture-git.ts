import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const IDENTITY = "Quartermaster evals <evals@quartermaster.invalid> 1764547200 +0000";

export function git(cwd: string, args: string[], options: { input?: string; env?: Record<string, string> } = {}): string {
  const run = Bun.spawnSync(["git", "-C", cwd, ...args], {
    stdin: options.input === undefined ? "ignore" : Buffer.from(options.input),
    stdout: "pipe", stderr: "pipe", env: { ...process.env, ...options.env },
  });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")} in ${cwd}: ${run.stderr.toString().trim() || `exit code ${run.exitCode}`}`);
  return run.stdout.toString().trim();
}

/** Batch normalized files so creating a fixture doesn't launch two Git processes per file. */
export function commit(repo: string, files: Map<string, Buffer>, message: string, parent?: string): string {
  const dir = mkdtempSync(join(repo, ".git", "fixture-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    const names = [...files.keys()].sort();
    const paths = names.map((name, i) => {
      const path = join(dir, String(i));
      writeFileSync(path, files.get(name)!);
      return path;
    });
    const blobs = git(repo, ["hash-object", "-w", "--no-filters", "--", ...paths]).split(/\r?\n/);
    if (blobs.length !== names.length) throw new Error("Incomplete fixture blob list");
    const input = names.map((name, i) => `100644 ${blobs[i]}\t${name}\0`).join("");
    git(repo, ["update-index", "-z", "--index-info"], { env, input });
    const tree = git(repo, ["write-tree"], { env });
    const text = `tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author ${IDENTITY}\ncommitter ${IDENTITY}\n\n${message}\n`;
    return git(repo, ["hash-object", "-t", "commit", "-w", "--stdin"], { input: text });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
