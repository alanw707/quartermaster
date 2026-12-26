import {add,sub} from './sub.mjs';
sub('test/efficiency.test.ts','      why: "fixture",','      sessionId: id + "-" + trial, why: "fixture",');
sub('test/efficiency.test.ts','b.trials[2]!.cost[0]!.amount = 500;', 'b.trials[2]!.cost[0]!.amount = 500;\n  b.trials[2]!.cost[0]!.input = 440;');
add('test/efficiency.test.ts',`
test("an efficiency trial must identify an independent session with complete prices", () => {
  const a = fixture("a", 100), b = fixture("b", 30);
  const duplicate = structuredClone(b);
  duplicate.trials[1] = { ...duplicate.trials[0]!, trial: 2 };
  expect(() => compareEfficiency(a, duplicate)).toThrow("session");
  for (const trial of [...a.trials, ...b.trials]) trial.cost[0]!.unit = "";
  expect(() => compareEfficiency(a, b)).toThrow("cost");
});
`);
add('test/checks-auto.test.ts',`
test("an unrelated passing subset does not repeat a boost for an earlier failure", async () => {
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: [STATUS, FINE], thinking: "low", adaptiveThinking: true }));
  fake.script(call("w1", "write", { path: "broken.txt", content: "oops" }), { chunks: ["Changed."] }, { chunks: ["Checked."] }, { chunks: ["Done."] });
  const { s, record } = await session();
  await s.turn("break it");
  await s.turn("inspect");
  await s.runChecks({ names: ["fine"] });
  await s.turn("now?");
  s.end("user_exit");
  const reports = record().filter(e => e.type === "checks_reported");
  expect(reports).toHaveLength(2);
  expect(reports[0]!.verdict).toHaveProperty("boost");
  expect(reports[1]!.verdict).not.toHaveProperty("boost");
});

for (const enabled of [true, false]) test("continuation keeps initial optimization opt-in: " + enabled, async () => {
  const configure = (on: boolean) => writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: [STATUS], thinking: "low", adaptiveThinking: on, tools: { interface: on ? "compact" : "default" } }));
  configure(enabled);
  fake.script(call("w1", "write", { path: "broken.txt", content: "oops" }), { chunks: ["Changed."] }, { chunks: ["Back."] });
  const { s, record } = await session();
  await s.turn("break it");
  s.end("user_exit");
  configure(!enabled);
  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  await continued.turn("back");
  continued.end("user_exit");
  expect(continued.settings.settings.tools.interface).toBe(enabled ? "compact" : "default");
  const report = record().find(e => e.type === "checks_reported")!;
  expect(Boolean((report.verdict as ReportedVerdict).boost)).toBe(enabled);
});
`.replace('as ReportedVerdict','as { boost?: unknown }'));
