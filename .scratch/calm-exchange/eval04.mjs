import {sub,add} from './sub.mjs';
const p='src/eval/run.ts';
sub(p,'import { qmHome }','import { qmHome, sessionsDir }');
sub(p,'  /** The settings the session ran on','  /** Includes the chief and all started workers. Absent on old chief-only captures. */\n  accounting?: { complete: boolean; workers: number; retries: number };\n  /** The settings the session ran on');
sub(p,'  const session = new Session({ connection, cwd: worktree, onEvent: () => {}, permissionLevel: "yolo", settings, extensions });',`  const workers = new Set<string>();
  const session = new Session({ connection, cwd: worktree, permissionLevel: "yolo", settings, extensions,
    onEvent(event) { if (event.type === "worker_started") workers.add(event.workerId); },
  });`);
sub(p,'  const events = readRecord(session.record.path, () => {});',`  const accounting = { complete: true, workers: workers.size, retries: 0 };
  const incomplete = () => { accounting.complete = false; };
  const events = readRecord(session.record.path, incomplete);`);
sub(p,'  const figures = usageFigures(events.filter((e) => e.type === "turn_usage") as unknown as TurnUsage[]);',`  // Worker lifecycle events are live, not in the chief record. Eval workers cannot
  // delegate. Read only this trial's workers, never scan unrelated sessions.
  const turns: TurnUsage[] = [];
  function collect(record: typeof events) {
    const usage = record.filter(e => e.type === "turn_usage") as unknown as TurnUsage[];
    if (!record.some(e => e.type === "session_end") || !usage.length || usage.some(t => t.countedLocally || t.cacheReported === false || !t.requests)) incomplete();
    for (const event of record) {
      if (event.type === "request_retry" && event.waitFrom !== "renewed-token") accounting.retries++;
      if (event.type === "request_failed" && event.sent !== false) incomplete();
    }
    turns.push(...usage);
  }
  collect(events);
  for (const worker of workers) {
    try {
      const record = readRecord(join(sessionsDir(), worker + ".jsonl"), incomplete);
      if (record.some(e => e.type === "started_from" && e.kind === "brief" && e.chief === sessionId)) collect(record);
      else incomplete();
    } catch { incomplete(); }
  }
  const figures = usageFigures(turns);`);
sub(p,'    ...figures,','    accounting,\n    ...figures,');
sub('src/eval/compare.ts','if (event.type === "request_retry") figures.requestRetries++;','if (event.type === "request_retry" && event.waitFrom !== "renewed-token") figures.requestRetries++;');
add('test/eval-run.test.ts',`
test("trial accounting includes the worker's own output exactly once", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "delegate1", name: "delegate", input: { jobs: [{ brief: "Review the fixture" }] } }, usage: { input: 100, output: 10 } },
    { chunks: ["Reviewed."], usage: { input: 200, output: 80 } },
    { chunks: ["Done."], usage: { input: 300, output: 20 } },
  );
  const result = await runEvaluation({ suite: join(suite, "1-fixes"), provider: "anthropic", model: MODEL, runsDir, ...io() });
  expect(result.ran).toBe(true);
  if (!result.ran) return;
  expect(result.run.trials[0]).toMatchObject({ accounting: { workers: 1, complete: true }, requests: 3, tokens: { output: 110 } });
  expect(result.run.totals.tokens.output).toBe(110);
}, 30_000);
`);
