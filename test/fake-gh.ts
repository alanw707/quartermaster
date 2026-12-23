import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Sandbox } from "./harness.ts";

/**
 * A stand-in for the GitHub CLI, run as a program: it answers the few calls Quartermaster makes from
 * `gh.json`, which the test writes, and keeps every call's arguments in it. The repository's remote names
 * github.com, and Git's `insteadOf` sends it to a bare folder, so commits and pushes are real.
 */
export type FakeGitHub = { signedOut?: boolean; pull?: any; log?: string; runGoing?: boolean; older?: boolean; calls: { args: string[]; input: string }[] };

if (import.meta.main) {
  const [file, ...args] = process.argv.slice(2) as [string, ...string[]];
  const state = JSON.parse(readFileSync(file, "utf8")) as FakeGitHub;
  const input = args.includes("--body-file=-") ? await Bun.stdin.text() : "";
  state.calls.push({ args, input });
  const save = () => writeFileSync(file, JSON.stringify(state));
  save();
  const fail = (words: string): never => { console.error(words); process.exit(1); };
  const branch = Bun.spawnSync(["git", "branch", "--show-current"]).stdout.toString().trim();
  if (state.signedOut) fail("To get started with GitHub CLI, please run:  gh auth login");
  const call = args.slice(0, 2).join(" ");
  if (call === "repo view") console.log(JSON.stringify({ defaultBranchRef: { name: "main" } }));
  else if (call === "pr view") {
    if (state.pull?.headRefName !== branch) fail(`no pull requests found for branch "${branch}"`);
    console.log(JSON.stringify(state.pull));
  } else if (call === "pr create") {
    const flag = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
    if (Bun.spawnSync(["git", "ls-remote", "--exit-code", "origin", `refs/heads/${branch}`]).exitCode !== 0) fail("the branch was not pushed");
    state.pull = {
      number: 12, url: "https://github.com/acme/app/pull/12", title: flag("title"), state: "OPEN", isDraft: args.includes("--draft"),
      mergeable: "MERGEABLE", baseRefName: flag("base"), headRefName: branch, statusCheckRollup: [],
    };
    save();
    console.log(state.pull.url);
  } else if (call === "run view" && state.runGoing) fail("run 5 is still in progress; logs will be available when it is complete");
  else if (args[0] === "api" && state.older && args.includes("--allow-escape-sequences")) fail("unknown flag: --allow-escape-sequences");
  else if (args.at(-1) === "repos/acme/app/actions/jobs/7/logs") process.stdout.write(state.log ?? "");
  else if (call === "run view") process.stdout.write(state.log ?? "");
  else fail(`the fake gh does not know: ${args.join(" ")}`);
}

/** Make `box.work` a repository of github.com/acme/app, its first commit pushed. `env` is for `serve`. */
export function fakeGitHub(box: Sandbox) {
  const file = join(box.home, "..", "gh.json");
  const bare = join(box.home, "..", "remote.git");
  const git = (...args: string[]): string => {
    const run = Bun.spawnSync(["git", "-C", box.work, ...args], { stdout: "pipe", stderr: "pipe" });
    if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
    return run.stdout.toString().trim();
  };
  const read = () => JSON.parse(readFileSync(file, "utf8")) as FakeGitHub;
  const set = (change: Partial<FakeGitHub>) => writeFileSync(file, JSON.stringify({ calls: [], ...(existsSync(file) ? read() : {}), ...change }));
  set({});
  Bun.spawnSync(["git", "init", "-q", "--bare", "-b", "main", bare]);
  git("init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"]]) git("config", key!, value!);
  git("config", `url.${bare.replaceAll("\\", "/")}.insteadOf`, "https://github.com/acme/app.git");
  git("remote", "add", "origin", "https://github.com/acme/app.git");
  writeFileSync(join(box.work, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  git("push", "-q", "-u", "origin", "main");
  return { git, read, set, env: { QM_GH_COMMAND: JSON.stringify([process.execPath, import.meta.path, file]) } };
}

/** One entry of GitHub's list of checks. */
export const checkRun = (name: string, conclusion: string | null, job = 7) => ({
  __typename: "CheckRun", name, workflowName: "CI", status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion: conclusion ?? "",
  startedAt: "2026-12-22T10:00:00Z", detailsUrl: `https://github.com/acme/app/actions/runs/5/job/${job}`,
});
