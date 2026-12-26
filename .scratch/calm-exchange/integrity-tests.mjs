import {sub,add} from './sub.mjs';
sub('extensions/retro/index.ts','  const sendNearest = () => qm.sendMessage(nearestMemories(cwd, qm.record.events()), { deliverAs: "nextTurn" });',`  const sendNearest = () => {
    // This list includes even expired removal candidates. Never bypass the
    // automatic recall policy; explicit tool reads still include warnings.
    if (!qm.settings.memory.integrity) qm.sendMessage(nearestMemories(cwd, qm.record.events()), { deliverAs: "nextTurn" });
  };`);
const p='test/handoff-failures.test.ts';
const report='Last assistant report (unverified; recheck before relying on it):';
const files='Successful write or edit calls (not proof of correctness):';
for(const [path,body] of [[p,'Wrote the notes.'],[p,'All done.'],[p,'Renamed it.'],['test/serve-handoff.test.ts','Found it in src/widget.ts.']])sub(path,'## Done so far\\n'+body,'## Done so far\\n'+report+'\\n'+body);
for(const body of ['- notes.md','- a.ts'])sub(p,'## Files involved\\n'+body,'## Files involved\\n'+files+'\\n'+body);
sub('test/serve-handoff.test.ts','  "## Files involved",','  "## Files involved\\n'+files+'",');
sub(p,'test("leaves a section empty when the record has nothing for it"','test("keeps evidence labels without inventing results for an empty record"');
sub(p,'["## Goal", "## Done so far", "## Decisions made", "## Files involved",','["## Goal", "## Done so far\\n'+report+'", "## Decisions made", "## Files involved\\n'+files+'",');
sub(p,'      user("rename the widget"),\n      call("1"','      user("Unverified advice", { by: "memory" }),\n      user("Prior checks", { by: "quartermaster" }),\n      user("rename the widget"),\n      call("1"');
add('test/retro.test.ts',`
test("Memory Integrity keeps proposals pending and omits automatic retrospective memory lists", async () => {
  writeConfig({ memory: { recall: false, integrity: true }, retro: { autoApply: true } });
  fake.script({ chunks: ["Renamed."] }, { chunks: [proposalsBlock([PROPOSALS[0], PROPOSALS[4]])] });
  expect((await box.run(RUN, "rename the widget\\n/retro\\n", env)).code).toBe(0);
  const events = box.records()[0]!;
  expect(ofType(events, "improvement_proposal")).toHaveLength(2);
  expect(ofType(events, "proposal_decision")).toHaveLength(0);
  expect(JSON.stringify(fake.requests[1]!.json.messages)).not.toContain("use-bun-1a2b3c");
});
`);
add('test/memory.test.ts',`
test("a project cannot turn off Memory Integrity to inject unreviewed pins or recalls", async () => {
  copyFixtures();
  write(join(box.home, "config.json"), JSON.stringify({ memory: { integrity: true } }));
  write(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ memory: { integrity: false } }));
  fake.script({ chunks: ["OK."] });
  expect((await box.run(RUN, "how do I run the tests with bun\\n", env)).code).toBe(0);
  const events = records()[0]!;
  expect(start(events).settings.memory.integrity).toBe(true);
  expect(systemOf(fake.requests[0]!)).not.toContain("British spelling");
  expect(start(events).memory).toEqual({ index: [], pinned: [] });
  expect(recallNotes(events)).toHaveLength(0);
  expectRecordPassesBothChecks(events);
});
`);
