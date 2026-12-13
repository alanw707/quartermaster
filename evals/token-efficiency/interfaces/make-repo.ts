import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The tool-interface suite's repository (milestone 7B, ticket 05): `repo/`, beside this file, built from
 * `project/` with git's plumbing alone, so every machine makes the same commit and the tasks' pinned revision is
 * found in it. One commit, `base` on `main`: both tasks start there.
 *
 * Every file's line endings are made LF and the author and date are fixed, so the hash below is what any machine
 * gets; nothing is signed or run through a hook. The project's tests are kept here as `tests/*.check.ts`, so that
 * Quartermaster's own `bun test` passes them by, and are named `tests/*.test.ts` in the repository. (`checks/*.check.ts`,
 * each task's acceptance check, keep their names there: the tasks run them by path.) The project has no
 * `tsconfig.json` and no dependencies: no setup, and no code tools in any arm, so the arms differ in the file tools alone.
 *
 *   bun evals/token-efficiency/interfaces/make-repo.ts      makes repo/ (again, when it is missing the revision)
 */

export const SUITE = import.meta.dir;
export const PROJECT = join(SUITE, "project");

/** The commit the tasks start from. */
export const REVISION = "c59a834c11e5a004c434d0e1e3fa61a079b17363";

const IDENTITY = "Quartermaster evals <evals@quartermaster.invalid> 1764547200 +0000";

function git(cwd: string, args: string[], options: { input?: string | Buffer; env?: Record<string, string> } = {}): string {
  const run = Bun.spawnSync(["git", "-C", cwd, ...args], {
    stdin: options.input === undefined ? "ignore" : typeof options.input === "string" ? Buffer.from(options.input) : options.input,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...options.env },
  });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")} in ${cwd}: ${run.stderr.toString().trim() || `exit code ${run.exitCode}`}`);
  return run.stdout.toString().trim();
}

/** The project's files by their path in the repository, with LF line endings. */
function projectFiles(dir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
        continue;
      }
      let name = relative(dir, path).split("\\").join("/");
      if (/^tests\/[^/]+\.check\.ts$/.test(name)) name = name.replace(/\.check\.ts$/, ".test.ts");
      files.set(name, Buffer.from(readFileSync(path, "utf8").replace(/\r\n/g, "\n"), "utf8"));
    }
  };
  walk(dir);
  return files;
}

/** Write a commit of these files through a temporary index; its hash. */
function commit(repo: string, files: Map<string, Buffer>, message: string): string {
  const index = join(repo, ".git", "make-repo.index");
  rmSync(index, { force: true });
  const env = { GIT_INDEX_FILE: index };
  for (const [name, content] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const blob = git(repo, ["hash-object", "-w", "--no-filters", "--stdin"], { input: content });
    git(repo, ["update-index", "--add", "--cacheinfo", `100644,${blob},${name}`], { env });
  }
  const tree = git(repo, ["write-tree"], { env });
  rmSync(index, { force: true });
  const text = `tree ${tree}\nauthor ${IDENTITY}\ncommitter ${IDENTITY}\n\n${message}\n`;
  return git(repo, ["hash-object", "-t", "commit", "-w", "--stdin"], { input: text });
}

/** Whether `repo` is made: its `base` tag is the pinned commit (a run stopped half way has the commit and not the tag). */
const isMade = (repo: string) =>
  Bun.spawnSync(["git", "-C", repo, "rev-parse", "-q", "--verify", "refs/tags/base^{commit}"], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim() === REVISION;

/**
 * Make the suite's repository in `dest` (default `repo/` beside this file): nothing to do when it already holds the
 * revision. Throws when the commit comes out other than pinned: `project/` was changed without the hash here and in
 * the tasks' `task.json`.
 */
export function makeRepo(dest: string = join(SUITE, "repo")): string {
  if (existsSync(join(dest, ".git")) && isMade(dest)) return REVISION;
  mkdirSync(dest, { recursive: true });
  if (!existsSync(join(dest, ".git"))) git(dest, ["init", "-q", "-b", "main"]);
  const made = commit(dest, projectFiles(PROJECT), "The order service");
  if (made !== REVISION) throw new Error(`the suite's commit is not the pinned one: it is ${made}, pinned ${REVISION}`);
  git(dest, ["update-ref", "refs/heads/main", made]);
  git(dest, ["tag", "-f", "base", made]);
  git(dest, ["reset", "-q", "--hard", "main"]);
  return made;
}

if (import.meta.main) {
  console.log(`base ${makeRepo()}`);
  console.log(`made ${join(SUITE, "repo")}`);
}
