import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { twoRuns, type TwoRuns } from "./eval-fixture.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Evaluation runs through `qm serve` (milestone nine, ticket 08), as the
 * Suggestions view lists them: two real runs on the fake provider, written to
 * the sandbox's home; the list, one run's run.json, and their comparison with
 * each trial linked to its session in the app.
 */

let fake: FakeProvider;
let box: Sandbox;
let core: Served;
let runs: TwoRuns;

beforeAll(async () => {
  fake = startFakeProvider();
  box = sandbox();
  runs = await twoRuns(fake, join(box.work, ".."), box.home, box.agents);
  core = await serve(box);
}, 120_000);

afterAll(async () => {
  await core?.stop();
  await fake.stop();
  box.cleanup();
});

test("the runs are listed newest first: label, model, date, outcome counts and where each is", async () => {
  const body = await core.json("/api/eval/runs");
  expect(body.dir).toBe(runs.runsDir);
  expect(body.skipped).toEqual([]);
  expect(body.runs).toHaveLength(2);
  expect(body.runs[0]).toMatchObject({
    id: runs.candidate.run.id,
    label: "candidate",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    startedAt: runs.candidate.run.startedAt,
    tasks: 3,
    trials: 3,
    outcomes: { completed: 3, "false-claim": 0 },
    path: runs.candidate.path,
  });
  expect(body.runs[1]).toMatchObject({ id: runs.baseline.run.id, label: "baseline", outcomes: { completed: 2, "false-claim": 1 } });
});

test("a run opens its run.json whole; an unknown or ill-formed id is refused", async () => {
  const body = await core.json(`/api/eval/runs/${runs.baseline.run.id}`);
  expect(body.path).toBe(runs.baseline.path);
  expect(body.run).toEqual(runs.baseline.run);
  expect((await core.api("/api/eval/runs/20000101-000000-000000")).status).toBe(404);
  expect((await core.api("/api/eval/runs/not~an~id")).status).toBe(400);
});

test("two runs compare as Markdown, each trial linked to its session in the app", async () => {
  const { markdown } = await core.json(`/api/eval/compare?baseline=${runs.baseline.run.id}&candidate=${runs.candidate.run.id}`);
  expect(markdown).toContain("# Evaluation comparison: baseline → candidate");
  expect(markdown).toContain("| Completion rate | 1 of 2 (50%) | 2 of 2 (100%) | +50 points |");
  for (const trial of [...runs.baseline.run.trials, ...runs.candidate.run.trials]) expect(markdown).toContain(`[${trial.sessionId}](<#session/${trial.sessionId}>)`);
  // The app's links, not the files'.
  expect(markdown).not.toContain(".jsonl");
  expect(markdown).not.toContain("file:");
  const missing = await core.api(`/api/eval/compare?baseline=${runs.baseline.run.id}`);
  expect(missing.status).toBe(400);
  expect(((await missing.json()) as any).error).toBe("name the candidate run by its id");
});

test("runs of different suites are refused unless any=1", async () => {
  const id = "20991231-235959-000000";
  mkdirSync(join(runs.runsDir, id), { recursive: true });
  writeFileSync(join(runs.runsDir, id, "run.json"), JSON.stringify({ ...runs.candidate.run, id, label: "elsewhere", suite: join(box.work, "other-suite") }));
  const refused = await core.api(`/api/eval/compare?baseline=${runs.baseline.run.id}&candidate=${id}`);
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as any).error).toContain("the runs are of different suites");
  const { markdown } = await core.json(`/api/eval/compare?baseline=${runs.baseline.run.id}&candidate=${id}&any=1`);
  expect(markdown).toContain("> The runs are of different suites");
});
