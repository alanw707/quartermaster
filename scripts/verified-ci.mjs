// Only reuse successful CI for this commit or an identical, up-to-date PR head.
// A skipped matrix never counts as proof. API errors fall back to running tests.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8", timeout: 15000 }).trim();
const git = (...args) => run("git", ...args);
const api = path => JSON.parse(run("gh", "api", "repos/" + process.env.GITHUB_REPOSITORY + "/" + path));

function verified() {
  const head = git("rev-parse", "HEAD");
  const candidates = [[head, "push"]];
  const parents = git("show", "-s", "--format=%P", "HEAD").split(" ");
  if (parents.length === 2 && git("rev-parse", "HEAD^{tree}") === git("rev-parse", "HEAD^2^{tree}")) {
    const behind = run("gh", "api", "repos/" + process.env.GITHUB_REPOSITORY + "/compare/" + parents.join("..."), "--jq", ".behind_by");
    if (behind === "0") candidates.push([parents[1], "pull_request"]);
  }
  for (const [sha, event] of candidates) {
    const runs = api("actions/workflows/ci.yml/runs?status=success&event=" + event + "&head_sha=" + sha);
    for (const result of runs.workflow_runs) {
      if (result.head_repository?.full_name !== process.env.GITHUB_REPOSITORY) continue;
      const { jobs } = api("actions/runs/" + result.id + "/jobs");
      if ([1, 2, 3, 4, 5, 6].every(n => jobs.some(j => j.name === "test (" + n + ")" && j.conclusion === "success"))) {
        console.log("Verified identical source in " + result.html_url);
        return true;
      }
    }
  }
  return false;
}
try {
  if (verified()) appendFileSync(process.env.GITHUB_OUTPUT, "verified=true\n");
} catch {
  console.warn("No reusable CI evidence. Running all tests.");
}
