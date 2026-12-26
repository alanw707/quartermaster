import {add,sub} from './sub.mjs';
sub('test/efficiency.test.ts','  b.trials[0]!.accounting!.models.pop();',`  b.trials[0]!.accounting!.models = ["test/cheap"];
  expect(() => compareEfficiency(a, b)).toThrow("Unexpected model");
  b.trials[0]!.accounting!.models = ["test/test"];`);
add('test/efficiency.test.ts',`
test("duplicate check names cannot reuse a single passing result", () => {
  const a = fixture("a", 100), b = fixture("b", 30);
  b.trials[0]!.checks![0]!.required = false;
  expect(() => compareEfficiency(a, b)).toThrow("missing checks");
  b.trials[0]!.checks![0]!.required = true;
  for (const t of [...a.trials, ...b.trials]) {
    t.settings!.checks.list.push(filledCheck({ name: "test", command: "bun lint" }));
    t.checks!.push({ name: "unrelated", required: true, outcome: "pass" });
  }
  expect(() => compareEfficiency(a, b)).toThrow("missing checks");
});
`);
