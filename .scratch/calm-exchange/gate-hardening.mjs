import {sub,add} from './sub.mjs';
sub('src/eval/run.ts','accounting?: { revision: string | null;','accounting?: { revision: string | null; models: string[];');
sub('src/eval/run.ts','const accounting = { revision, complete:', 'const accounting = { revision, models: [] as string[], complete:');
sub('src/eval/run.ts','    turns.push(...usage);',`    for (const turn of usage) {
      const model = turn.provider + "/" + turn.model;
      if (!accounting.models.includes(model)) accounting.models.push(model);
    }
    turns.push(...usage);`);
sub('src/eval/run.ts','      if (event.type === "request_retry"','      if (event.type === "model_changed") incomplete();\n      if (event.type === "request_retry"');
sub('src/eval/efficiency.ts','        const arm = attempts[0]!.settings;',`        const configured = t.settings.checks.list;
        if (t.accounting.models?.length !== 1 || t.accounting.models[0] !== run.provider + "/" + run.model ||
            !t.checks || configured.length !== t.checks.length || !configured.every(check =>
              t.checks!.some(c => c.name === check.name && c.required === check.required))) {
          throw new Error(\x60Unexpected model or missing checks: \x24{task.name} trial \x24{t.trial}\x60);
        }
        const arm = attempts[0]!.settings;`);
sub('test/efficiency.test.ts','import { DEFAULT_SETTINGS }','import { filledCheck } from "../src/checks/config.ts";\nimport { DEFAULT_SETTINGS }');
sub('test/efficiency.test.ts','  return {\n    format:',`  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.checks.list = [filledCheck({ name: "test", command: "bun test" })];
  return {
    format:`);
sub('test/efficiency.test.ts','settings: structuredClone(DEFAULT_SETTINGS), accounting: { revision:', 'settings: structuredClone(settings), accounting: { models: ["test/test"], revision:');
add('test/efficiency.test.ts',`
test("a fallback or a missing required check cannot prove savings", () => {
  const a = fixture("a", 100), b = fixture("b", 30);
  b.trials[0]!.accounting!.models.push("test/cheap");
  expect(() => compareEfficiency(a, b)).toThrow("Unexpected model");
  b.trials[0]!.accounting!.models.pop();
  for (const t of [...a.trials, ...b.trials]) t.settings!.checks.list.push(filledCheck({ name: "lint", command: "bun lint" }));
  expect(() => compareEfficiency(a, b)).toThrow("missing checks");
});
`);
sub('test/eval-run.test.ts','accounting: { workers: 1, complete: true }','accounting: { workers: 1, models: ["anthropic/" + MODEL], complete: true }');
