/** Read-only diagnostics. Never rerun a job or use a summary to decide whether tests passed. */
import { execFileSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { appendFileSync } from "node:fs";

export function failures(log: string) {
  const found = new Map<string, string>();
  let file = "", context = "";
  const lines = log.split(/\r?\n/);
  for (const [i, raw] of lines.entries()) {
    const line = stripVTControlCharacters(raw).replace(/^\d{4}-\S+ /, "").replace(/^##\[group\]/, "");
    const suite = /^(test[\\/].+\.test\.tsx?):$/.exec(line);
    if (suite) {
      file = suite[1]!.replaceAll("\\", "/");
      context = "";
    }
    if (/^\d+ tests? failed:/.test(line)) break; // Bun repeats names after the last suite.
    if (/^\(pass\)/.test(line)) { context = ""; continue; }
    if (/^\s*\^ this test timed out/.test(line)) continue;
    if (file && line.startsWith("(fail) ")) {
      const name = line.slice(7).replace(/ \[[\d.]+ms\]$/, "");
      const category = /EPIPE|broken pipe/i.test(context) ? "Process pipe"
        : /timed out|TimeoutError/i.test(context) || /test timed out/.test(lines[i + 1] ?? "") ? "Timeout"
        : /browser/i.test(file) ? "Browser"
        : file.startsWith("test/ui") ? "UI"
        : /expect\(received\)/.test(context) ? "Assertion" : "Test";
      found.set(file + " — " + name, category);
      context = "";
    } else context = (context + "\n" + line).slice(-2000);
  }
  return found;
}

const api = (path: string) => execFileSync("gh", ["api", "--allow-escape-sequences", "repos/" + process.env.GITHUB_REPOSITORY + "/actions/" + path],
  { encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024 });

type Run = { id: number; run_attempt: number; conclusion: string };
type Job = { id: number; conclusion: string; name: string; html_url: string; steps: { name: string; conclusion: string }[] };

function failedJobs(id: number, attempt: number, read: typeof api) {
  const jobs: Job[] = JSON.parse(read("runs/" + id + "/attempts/" + attempt + "/jobs?per_page=100")).jobs;
  return jobs.filter(j => j.conclusion === "failure" && /^(?:checks \/ )?(?:test(?: \(\d+\))?|affected|previous)$/.test(j.name));
}

// Only display a bounded test identifier. Never echo raw logs or provider output.
const label = (s: string) => stripVTControlCharacters(s).replace(/[\r\n<>|\x60@]/g, " ").slice(0, 180);

export function summary(id: number, attempt: number, read = api) {
  const jobs = failedJobs(id, attempt, read);
  const history = new Map<string, Set<number>>();
  let scanned = 0, unavailable = 0;
  try {
    const runs: Run[] = JSON.parse(read("workflows/ci.yml/runs?per_page=100")).workflow_runs;
    for (const prior of runs.filter(r => r.id < id && (r.conclusion === "failure" || r.run_attempt > 1)).slice(0, 6)) {
      try {
        // Count only complete runs: a missing log must not contribute a partial match.
        const priorJobs = failedJobs(prior.id, 1, read);
        if (!priorJobs.length) continue;
        const keys = new Set<string>();
        for (const job of priorJobs) {
          for (const key of failures(read("jobs/" + job.id + "/logs")).keys()) keys.add(key);
        }
        for (const key of keys) {
          const ids = history.get(key) ?? new Set<number>();
          history.set(key, ids.add(prior.id));
        }
        scanned++;
      } catch { unavailable++; }
    }
  } catch { unavailable++; }
  const lines = ["## CI failure triage", "",
    "Compared with " + scanned + " earlier failed or rerun CI runs. A repeat needs investigation and can be a real regression.",
    ...(unavailable ? ["Some historical logs were unavailable."] : []), ""];
  for (const job of jobs) {
    lines.push("### [" + label(job.name) + "](" + job.html_url + ")", "");
    try {
      const cases = failures(read("jobs/" + job.id + "/logs"));
      if (!cases.size) lines.push("Failed step — " + label(job.steps.find(s => s.conclusion === "failure")?.name ?? "See job log"));
      for (const [key, kind] of cases) {
        const matches = [...(history.get(key) ?? [])];
        const links = matches.map(n => "[run " + n + "](https://github.com/" + process.env.GITHUB_REPOSITORY + "/actions/runs/" + n + ")");
        lines.push("- **" + kind + "** · " + "\x60" + label(key) + "\x60" + (links.length ? " · Seen in " + links.join(", ") : ""));
      }
    } catch { lines.push("Log unavailable. See the linked job."); }
    lines.push("");
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const markdown = summary(Number(process.env.GITHUB_RUN_ID), Number(process.env.GITHUB_RUN_ATTEMPT));
  appendFileSync(process.env.GITHUB_STEP_SUMMARY!, markdown + "\n");
}
