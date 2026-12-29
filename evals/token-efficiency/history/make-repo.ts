import { commit, git } from "../../fixture-git.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The history-strategy suite's repository (milestone 7B, ticket 05): `repo/`, beside this file, built from
 * `project/` with git's plumbing alone, so every machine makes the same commits and the tasks' pinned revisions
 * are found in it.
 *
 *   project/base/          depots, a small TypeScript project of ten zone modules with large rate tables: commit `base` on `main`
 *   project/<overlay>/     files that replace base's: a commit on top of `base`, tagged `<overlay>`
 *
 * Every file's line endings are made LF and the author and dates are fixed, so the hashes below are what any
 * machine gets; nothing is signed or run through a hook. The project's tests are kept here as
 * `tests/*.check.ts`, so that Quartermaster's own `bun test` passes them by, and are named `tests/*.test.ts` in
 * the repository. (`checks/*.check.ts`, each task's acceptance check, keep their names there: the tasks run them by
 * path.)
 *
 *   bun evals/token-efficiency/history/make-repo.ts     makes repo/ (again, when it is missing a revision)
 */

export const SUITE = import.meta.dir;
export const PROJECT = join(SUITE, "project");

/** The commits the tasks start from, by tag; `base` is also `main`. */
export const REVISIONS = {
  base: "bcb1e1785a2a301705cadc767033f121b837111d",
  bugs: "e3490bfa5d98ed0d4d16d40cc994fa78ca9ef74d",
} as const;

export type RevisionName = keyof typeof REVISIONS;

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
  const made: Record<string, string> = { base: commit(dest, base, "Depots") };
  for (const overlay of Object.keys(REVISIONS).filter((name) => name !== "base")) {
    const files = new Map(base);
    for (const [name, content] of layerFiles(join(PROJECT, overlay))) files.set(name, content);
    made[overlay] = commit(dest, files, `Depots, for the ${overlay} task`, made.base);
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
