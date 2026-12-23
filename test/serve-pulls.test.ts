import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checksOf, logExcerpt, repoOf } from "../src/pull-request.ts";
import { checkRun, fakeGitHub } from "./fake-gh.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/** Pull requests through `qm serve` (ADR-0036): real Git, with a stand-in for the GitHub CLI. */

let fake: FakeProvider;
let box: Sandbox;
let hub: ReturnType<typeof fakeGitHub>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  hub = fakeGitHub(box);
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const get = async (path: string) => {
  const response = await core!.api(path);
  return { status: response.status, body: (await response.json()) as any };
};
const post = async (path: string, body: unknown = {}) => {
  const response = await core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as any };
};

/** A session that has written one.txt and said so; its API path. */
async function worked(): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0", QM_SUGGESTIONS: "0", ...hub.env });
  fake.script({ chunks: [], toolUse: { id: "toolu_1", name: "write", input: { path: "one.txt", content: "one\n" } } }, { chunks: ["Added one.txt."] });
  const { body } = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" });
  const base = `/api/sessions/${body.id}`;
  await post(`${base}/messages`, { text: "Add the first file" });
  await eventually("the reply", async () => (await get(`${base}/pull/contents`)).body.body === "Added one.txt.");
  await eventually("the turn's end", async () => !(await get("/api/sessions")).body.sessions?.some((s: any) => s.live?.busy));
  return base;
}

test("a pull request holds only the chosen files, on a branch of its own", async () => {
  writeFileSync(join(box.work, "a.txt"), "mine, not the session's\n");
  const base = await worked();
  expect((await get(`${base}/pull`)).body).toEqual({ github: true });
  // Nothing was asked of GitHub: the branch is the default one.
  expect(hub.read().calls.filter((call) => call.args[0] === "pr")).toEqual([]);

  const form = (await get(`${base}/pull/contents`)).body;
  expect(form).toMatchObject({ base: "main", makes: true, commits: 0, title: "Add the first file", body: "Added one.txt.", more: 0 });
  expect(form.target).toMatch(/^qm\/[a-z0-9]+$/);
  expect(form.files).toEqual([{ path: "one.txt", change: "new", mine: true }, { path: "a.txt", change: "changed", mine: false }]);

  const opened = await post(`${base}/pull`, { title: "Add one", body: "Why:\n`one`", files: ["one.txt"], draft: true });
  expect(opened).toMatchObject({ status: 201, body: { pull: { number: 12, state: "open", draft: true, base: "main", checks: [] } } });
  expect(hub.git("branch", "--show-current")).toBe(form.target);
  expect(hub.git("show", "--name-only", "--format=%s", `origin/${form.target}`).split(/\n+/)).toEqual(["Add one", "one.txt"]);
  expect(hub.git("status", "--porcelain")).toBe("M a.txt");
  expect(hub.git("log", "--format=%s", "main")).toBe("first");
  expect(hub.read().calls.find((call) => call.args[1] === "create")!.input).toBe("Why:\n`one`");
  expect((await get(`${base}/pull`)).body).toMatchObject({ github: true, pull: { number: 12 }, waiting: { files: 0, commits: 0 } });

  // More work goes to the same pull request.
  writeFileSync(join(box.work, "one.txt"), "one, fixed\n");
  expect((await get(`${base}/pull`)).body.waiting).toEqual({ files: 1, commits: 0 });
  expect((await post(`${base}/pull/push`, { message: "Fix one", files: ["one.txt"] })).status).toBe(200);
  expect(hub.git("log", "-1", "--format=%s", `origin/${form.target}`)).toBe("Fix one");
  expect((await get(`${base}/pull`)).body.waiting).toEqual({ files: 0, commits: 0 });
}, 60_000);

test("a commit a hook refuses leaves the branch and the files as they were", async () => {
  const base = await worked();
  const hook = join(box.work, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\necho 'lint says no' >&2\nexit 1\n");
  chmodSync(hook, 0o755);
  const refused = await post(`${base}/pull`, { title: "Add one", body: "", files: ["one.txt"] });
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain("lint says no");
  expect(hub.git("branch", "--format=%(refname:short)")).toBe("main");
  expect(hub.git("diff", "--cached", "--name-only", "--diff-filter=M")).toBe("");
  expect(hub.read().calls.some((call) => call.args[1] === "create")).toBe(false);
}, 60_000);

test("problems are told in words, and nothing is offered away from GitHub", async () => {
  const base = await worked();
  hub.set({ signedOut: true });
  expect(await get(`${base}/pull/contents`)).toMatchObject({ status: 409, body: { error: "The GitHub CLI is not signed in. In a terminal, run: gh auth login" } });
  hub.set({ signedOut: false });
  expect((await post(`${base}/pull`, { title: "x\ny", files: ["one.txt"] })).status).toBe(400);
  expect((await post(`${base}/pull`, { title: "x", files: [] })).body.error).toBe("Choose at least one file.");
  expect((await post(`${base}/pull`, { title: "x", files: ["gone.txt"] })).body.error).toContain("gone.txt has no change to commit any more");
  expect((await post(`${base}/pull/push`, { message: "x", files: ["one.txt"] })).body.error).toBe("This branch has no open pull request.");
  hub.git("remote", "set-url", "origin", "https://example.com/acme/app.git");
  expect((await get(`${base}/pull`)).body).toEqual({ github: false });
}, 60_000);

test("a failing check becomes a message with the part of its log that says why", async () => {
  const base = await worked();
  await post(`${base}/pull`, { title: "Add one", body: "", files: ["one.txt"] });
  const { pull } = hub.read();
  hub.set({
    pull: { ...pull, statusCheckRollup: [checkRun("test", "FAILURE"), checkRun("lint", "SUCCESS"), checkRun("e2e", null)] },
    log: "test\tRun tests\t2026-12-22T10:00:01.0000000Z \x1b[31m##[error]expected 1, got 2\x1b[0m\ntest\tRun tests\t2026-12-22T10:00:02.0000000Z ##[error]Process completed with exit code 1.\n",
  });
  expect((await get(`${base}/pull`)).body.pull.checks.map((c: any) => [c.name, c.state])).toEqual([["test", "failed"], ["lint", "passed"], ["e2e", "running"]]);
  const { text } = (await post(`${base}/pull/failures`)).body;
  expect(text).toStartWith("Fix the failing check on pull request #12.");
  expect(text).toContain("```text\nError: expected 1, got 2");
  expect(text).not.toContain("lint");
  expect(text).not.toContain("\x1b");
  expect(hub.read().calls.at(-1)!.args).toEqual(["run", "view", "--repo", "acme/app", "--job", "7", "--log-failed"]);

  // Other jobs are still running: the finished one's log comes from GitHub itself, with an older gh too.
  for (const older of [false, true]) {
    hub.set({ runGoing: true, older, log: "\uFEFF2026-12-22T10:00:01.0000000Z Setting up\n2026-12-22T10:00:02.0000000Z ##[error]expected 3, got 4\n" });
    expect((await post(`${base}/pull/failures`)).body.text).toContain("Error: expected 3, got 4");
  }
}, 60_000);

test("remotes, checks and logs are read as they come", () => {
  expect(repoOf("https://github.com/acme/app.git")).toBe("acme/app");
  expect(repoOf("git@github.com:acme/app.git")).toBe("acme/app");
  expect(repoOf("ssh://git@github.acme.com:22/acme/app")).toBe("acme/app");
  expect(repoOf("https://gitlab.com/github/app.git")).toBeUndefined();
  expect(repoOf("D:/Git/github/app")).toBeUndefined();
  // Run again: only the later result counts.
  expect(checksOf([{ ...checkRun("test", "SUCCESS"), startedAt: "2026-12-22T11:00:00Z" }, checkRun("test", "FAILURE")]).map((c) => c.state)).toEqual(["passed"]);
  expect(checksOf([{ context: "deploy", state: "ERROR", targetUrl: "javascript:alert(1)" }])).toEqual([{ name: "deploy", state: "failed" }]);
  expect(logExcerpt("no marks here\nthe end")).toBe("no marks here\nthe end");
  expect(logExcerpt("x".repeat(5000)).length).toBe(3001);
});
