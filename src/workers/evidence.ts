import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { GitFailed } from "../workspace.ts";

/**
 * The evidence a writing Worker's report carries that the harness gathers itself (milestone ten, ticket 04):
 * the diff of its worktree against the commit it started from. Git runs with `Bun.spawn` and its arguments as a
 * list, as in workspace.ts: nothing passes through a shell.
 */

type Run = { code: number; out: string; err: string };

async function git(cwd: string, args: string[]): Promise<Run> {
  const child = Bun.spawn(["git", "-C", cwd, "-c", "core.quotepath=off", ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}

const DIFF = ["--no-color", "--no-ext-diff", "--no-textconv"];

/** Counts only, requested while a single job is open. Never ship live file bodies. */
export async function liveChanges(path: string, startHead: string) {
  const [tracked, others] = await Promise.all([
    git(path, ["diff", ...DIFF, "--no-renames", "--numstat", "-z", startHead, "--"]),
    git(path, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  if (tracked.code || others.code) throw new GitFailed("Could not inspect the running worktree.");
  const files = new Map<string, string>();
  for (const row of tracked.out.split("\0")) {
    const match = /^([0-9-]+)\t([0-9-]+)\t([\s\S]+)$/.exec(row);
    if (match) files.set(match[3]!, match[1] === "-" ? "Binary" : "+" + match[1] + " -" + match[2]);
  }
  const added = others.out.split("\0").filter(file => file && !files.has(file));
  const total = files.size + added.length;
  // Bound preview work independently of generated files and directories.
  let remaining = 2 * 1024 * 1024;
  for (const file of added.slice(0, Math.max(0, 50 - files.size))) {
    files.set(file, "New file");
    try {
      const full = join(path, file);
      const info = await lstat(full);
      if (!info.isFile() || info.size > remaining) continue;
      remaining -= info.size;
      const bytes = await readFile(full);
      if (bytes.includes(0)) { files.set(file, "Binary"); continue; }
      let lines = bytes.length && bytes.at(-1) !== 10 ? 1 : 0;
      for (const byte of bytes) if (byte === 10) lines++;
      files.set(file, "+" + lines + " -0");
    } catch { /* A running worker may move or delete a file during inspection. */ }
  }
  return { total, files: [...files].slice(0, 50).map(([path, counts]) => ({ path, counts })) };
}

/**
 * Everything a worktree holds that `startHead` did not: `git diff <startHead>` (its commits and its working
 * files, tracked ones) followed by each untracked file not ignored, as a new file's diff. Empty when nothing
 * changed. `GitFailed` when git cannot say.
 */
export async function worktreeDiff(path: string, startHead: string): Promise<string> {
  const tracked = await git(path, ["diff", ...DIFF, startHead, "--"]);
  if (tracked.code !== 0) throw new GitFailed(`git diff ${startHead} failed in ${path}: ${tracked.err.trim() || `exit code ${tracked.code}`}`);
  const listed = await git(path, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (listed.code !== 0) throw new GitFailed(`git ls-files failed in ${path}: ${listed.err.trim() || `exit code ${listed.code}`}`);
  const untracked = listed.out.split("\0").filter(Boolean).sort();
  const added: string[] = [];
  for (const file of untracked) {
    // `--no-index` exits 1 when the files differ, which a new file always does.
    const one = await git(path, ["diff", ...DIFF, "--no-index", "--", "/dev/null", file]);
    if (one.code > 1) throw new GitFailed(`git diff --no-index failed for ${file} in ${path}: ${one.err.trim() || `exit code ${one.code}`}`);
    added.push(one.out);
  }
  return [tracked.out, ...added].filter((part) => part.length > 0).join("");
}
