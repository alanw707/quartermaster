/**
 * Ticket 09's live trial: bun .scratch/chief-workers/live/run.ts <chief|single>
 *
 * A fresh detached worktree of this repository at HEAD, `qm serve` from this checkout on the developer's real
 * QM_HOME (its logins and records), one session sent the same feature request. In `chief` mode the chief delegates
 * to two writing workers on other models; this script then accepts each worker through the review API, as the app's
 * Accept button does, and waits for the chief's checks. In `single` mode workers are disabled for the worktree.
 * Both modes end with the same verification, run by this script. Writes a JSON summary next to this file.
 */
import { mkdirSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const mode = process.argv[2];
if (mode !== "chief" && mode !== "single") throw new Error("usage: run.ts <chief|single>");
const repo = join(import.meta.dir, "..", "..", "..");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const dir = join(tmpdir(), `qm-live-09-${mode}-${stamp}`);
const log = join(import.meta.dir, `${mode}-${stamp}.log`);
const note = (line: string) => { console.log(line); appendFileSync(log, line + "\n"); };

const sh = (cmd: string[], cwd = dir) => {
  const started = performance.now();
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString(), ms: Math.round(performance.now() - started) };
};

const TASK = `Add two small, independent options to the \`qm\` command line in this repository (Quartermaster).

1. \`qm sessions --limit <n>\`: list only the n newest sessions; n must be a positive integer, anything else fails with a usage message through \`fail\`. The totals lines then cover only the listed sessions, and when sessions were left out a last line says \`showing <n> of <total> sessions\`. \`qm sessions\` without the option is unchanged, and \`qm sessions delete <session>\` keeps working. The listing is \`listSessions\` in src/sessions.ts; tests go in test/sessions.test.ts.
2. \`qm worktrees --json\`: print what \`qm worktrees\` lists as a JSON array, one object per folder: { path, gitWorktree (boolean), branch (string or null), worktreeOf (string or null), session (id or null), ended (boolean or null), changed (boolean: branch or HEAD changed), leftovers ({ commits, uncommitted } or null) }. An empty list prints \`[]\`. Without the option the output is unchanged. The listing is \`worktreesListing\` in src/worktrees-cli.ts; put its test in a new test/worktrees-cli.test.ts.

Update the usage text at the top of src/cli.ts for both. A fresh checkout needs \`bun install --frozen-lockfile\` before anything runs. When you are done, \`bun run typecheck\` and the tests you touched must pass.`;

const CHIEF = `${TASK}

Work as a chief: delegate the two options in one \`delegate\` call to two writing workers at the same time, option 1 on model codex/gpt-6.2-sol and option 2 on codex/gpt-6-luna, each with a full brief. Do not edit files yourself. When both have reported, say what each did and stop: I review and accept their changes myself.`;

async function main() {
  mkdirSync(import.meta.dir, { recursive: true });
  const head = sh(["git", "rev-parse", "HEAD"], repo).out.trim();
  note(`mode ${mode}, base ${head}, folder ${dir}`);
  const add = sh(["git", "worktree", "add", "--detach", dir, head], repo);
  if (add.code !== 0) throw new Error(add.out);
  const install = sh(["bun", "install", "--frozen-lockfile"]);
  note(`chief folder install ${install.code} in ${install.ms} ms`);
  if (mode === "single") {
    // Uncommitted, and left out of the verification diff: a single session gets no delegate tool.
    const path = join(dir, ".quartermaster", "config.json");
    const config = JSON.parse(await Bun.file(path).text());
    writeFileSync(path, JSON.stringify({ ...config, workers: { enabled: false } }, null, 2) + "\n");
  }

  const token = crypto.randomUUID();
  const serve = Bun.spawn(["bun", "run", join(repo, "src", "cli.ts"), "serve"], {
    cwd: dir, env: { ...process.env, QM_SERVE_TOKEN: token, QM_NO_BROWSER: "1" }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  const reader = serve.stdout.getReader();
  let first = "";
  while (!first.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error("qm serve ended: " + first + (await new Response(serve.stderr).text()));
    first += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const { address } = JSON.parse(first.slice(0, first.indexOf("\n")));
  const api = async (path: string, body?: unknown): Promise<any> => {
    const reply = await fetch(address + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error(`${path}: ${reply.status} ${text}`);
    return text ? JSON.parse(text) : {};
  };

  const result: Record<string, unknown> = { mode, base: head, folder: dir };
  try {
    const { id } = await api("/api/sessions", { cwd: dir, provider: "codex", model: "gpt-6.3-astra", permissionLevel: "yolo" });
    result.session = id;
    note(`session ${id}`);
    const root = `/api/sessions/${id}`;
    const idle = async (limitMin: number) => {
      const deadline = performance.now() + limitMin * 60_000;
      let last = 0;
      while ((await api(root)).session.live?.busy) {
        if (performance.now() > deadline) throw new Error(`still busy after ${limitMin} minutes`);
        if (performance.now() - last > 60_000) { note(`  working… ${new Date().toISOString()}`); last = performance.now(); }
        await Bun.sleep(2000);
      }
    };
    await idle(2);
    const start = performance.now();
    await api(root + "/messages", { text: mode === "chief" ? CHIEF : TASK });
    await idle(60);
    result.turnMs = Math.round(performance.now() - start);
    note(`turn ended after ${result.turnMs} ms`);

    if (mode === "chief") {
      const { calls } = await api(root + "/combined");
      result.delegateCalls = calls.length;
      const accepts: unknown[] = [];
      for (const call of calls) {
        const route = `${root}/combined/${call.toolCallId}`;
        const view = await api(route);
        note(`delegate ${call.toolCallId}: ${view.workers.length} workers, conflicts ${JSON.stringify(view.conflicts ?? [])}`);
        for (const worker of view.workers) {
          note(`  worker ${worker.workerId} job ${worker.job} state ${worker.state} verdict ${JSON.stringify(worker.verdict?.status ?? worker.verdict)}`);
          if (worker.state !== "reported") { accepts.push({ workerId: worker.workerId, state: worker.state, accepted: false }); continue; }
          const plan = await api(route + "/accept/plan", { workerId: worker.workerId });
          const files = plan.files.map((f: any) => [f.path, f.result]);
          note(`  plan ${JSON.stringify(files)}`);
          const t = performance.now();
          const done = await api(route + "/accept", { planToken: plan.planToken });
          await idle(15);
          accepts.push({ workerId: worker.workerId, job: worker.job, files, checks: done.checks, acceptMs: Math.round(performance.now() - t) });
        }
      }
      result.accepts = accepts;
      result.acceptedMs = Math.round(performance.now() - start);
      const after = await api(root);
      result.chiefVerdict = after.session?.verdict ?? null;
    }
  } finally {
    serve.kill();
    await serve.exited;
  }

  // The same verification for both modes, from this script, not from the model's claims.
  const tests = ["test/sessions.test.ts", ...(existsSync(join(dir, "test", "worktrees-cli.test.ts")) ? ["test/worktrees-cli.test.ts"] : [])];
  const typecheck = sh(["bun", "run", "typecheck"]);
  const test = sh(["bun", "test", "--timeout", "30000", ...tests]);
  const diff = sh(["git", "diff", "--stat", "--", ".", ":!.quartermaster/config.json"]);
  const untracked = sh(["git", "ls-files", "--others", "--exclude-standard"]);
  result.verify = { typecheck: typecheck.code, tests, test: test.code, testTail: test.out.trim().split("\n").slice(-6).join("\n") };
  result.diffStat = diff.out.trim();
  result.untracked = untracked.out.trim();
  const cost = sh(["bun", "run", join(repo, "src", "cli.ts"), "cost", String(result.session), ...(mode === "chief" ? ["--tree"] : [])], repo);
  result.cost = cost.out.trim();
  note(JSON.stringify(result, null, 2));
  writeFileSync(join(import.meta.dir, `${mode}-${stamp}.json`), JSON.stringify(result, null, 2) + "\n");
}

await main();
