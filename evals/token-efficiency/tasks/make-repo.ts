import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The token-efficiency suite's repository (milestone 7B, ticket 06): `repo/`, beside this file, built from
 * `project/` with git's plumbing alone, so every machine makes the same commits and the tasks' pinned revisions
 * are found in it.
 *
 *   project/base/          almanac, a small TypeScript project with a noisy test suite: commit `base` on `main`
 *   project/<overlay>/     files that replace base's: a commit on top of `base`, tagged `<overlay>`
 *
 * Every file's line endings are made LF and the author and dates are fixed, so the hashes below are what any
 * machine gets; nothing is signed or run through a hook. The project's tests are kept here as
 * `tests/*.check.ts`, so that Quartermaster's own `bun test` passes them by, and are named `tests/*.test.ts` in
 * the repository. (`checks/*.check.ts`, each task's acceptance check, keep their names there: the tasks run them by
 * path.)
 *
 *   bun evals/token-efficiency/tasks/make-repo.ts      makes repo/ (again, when it is missing a revision)
 */

export const SUITE = import.meta.dir;
export const PROJECT = join(SUITE, "project");

/** The commits the tasks start from, by tag; `base` is also `main`. */
export const REVISIONS = {
  base: "586b9973a98d1c58e929c78c152931e7738025eb",
  noisy: "fca124d10d88df25fe9b07420335e5ccaee6cd5a",
  "long-file": "86bf74ba81c0eeaed769a2313d6068e6d605d10b",
} as const;

export type RevisionName = keyof typeof REVISIONS;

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

/** A layer's files by their path in the repository, with LF line endings. */
function layerFiles(dir: string): Map<string, Buffer> {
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

/** Write a commit of these files, with this parent, through a temporary index; its hash. */
function commit(repo: string, files: Map<string, Buffer>, message: string, parent?: string): string {
  const index = join(repo, ".git", "make-repo.index");
  rmSync(index, { force: true });
  const env = { GIT_INDEX_FILE: index };
  for (const [name, content] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const blob = git(repo, ["hash-object", "-w", "--no-filters", "--stdin"], { input: content });
    git(repo, ["update-index", "--add", "--cacheinfo", `100644,${blob},${name}`], { env });
  }
  const tree = git(repo, ["write-tree"], { env });
  rmSync(index, { force: true });
  const text = `tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author ${IDENTITY}\ncommitter ${IDENTITY}\n\n${message}\n`;
  return git(repo, ["hash-object", "-t", "commit", "-w", "--stdin"], { input: text });
}

const hasCommit = (repo: string, hash: string) => Bun.spawnSync(["git", "-C", repo, "cat-file", "-e", `${hash}^{commit}`], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

/**
 * Make the suite's repository in `dest` (default `repo/` beside this file): nothing to do when it already holds
 * every revision. Throws when a commit comes out other than pinned: `project/` was changed without the hashes
 * here and in the tasks' `task.json`.
 */
export function makeRepo(dest: string = join(SUITE, "repo")): Record<RevisionName, string> {
  if (existsSync(dest) && Object.values(REVISIONS).every((hash) => hasCommit(dest, hash))) return { ...REVISIONS };
  mkdirSync(dest, { recursive: true });
  if (!existsSync(join(dest, ".git"))) git(dest, ["init", "-q", "-b", "main"]);
  const base = layerFiles(join(PROJECT, "base"));
  const made: Record<string, string> = { base: commit(dest, base, "Almanac") };
  for (const overlay of Object.keys(REVISIONS).filter((name) => name !== "base")) {
    const files = new Map(base);
    for (const [name, content] of layerFiles(join(PROJECT, overlay))) files.set(name, content);
    made[overlay] = commit(dest, files, `Almanac, for the ${overlay} task`, made.base);
  }
  const wrong = Object.entries(REVISIONS).filter(([name, hash]) => made[name] !== hash);
  if (wrong.length > 0) {
    throw new Error(`the suite's commits are not the pinned ones: ${wrong.map(([name, hash]) => `${name} is ${made[name]}, pinned ${hash}`).join("; ")}`);
  }
  git(dest, ["update-ref", "refs/heads/main", made.base!]);
  for (const [name, hash] of Object.entries(made)) git(dest, ["tag", "-f", name, hash]);
  git(dest, ["reset", "-q", "--hard", "main"]);
  return made as Record<RevisionName, string>;
}

if (import.meta.main) {
  const made = makeRepo();
  for (const [name, hash] of Object.entries(made)) console.log(`${name.padEnd(10)} ${hash}`);
  console.log(`made ${join(SUITE, "repo")}`);
}
