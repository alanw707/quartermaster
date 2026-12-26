import {sub,add} from './sub.mjs';
const p='src/eval/efficiency.ts';
sub(p,'const completed =',`// Except for the two experimental switches, each arm must use the same
// effective settings, not just the overrides printed in the run header.
function fixedSettings(settings: NonNullable<Trial["settings"]>) {
  return JSON.stringify({ ...settings, adaptiveThinking: false, tools: { ...settings.tools, interface: "default" } });
}

const completed =`);
sub(p,`            t.settings.thinking !== reference.settings.thinking || JSON.stringify(t.settings.checks) !== JSON.stringify(reference.settings.checks) ||
            t.settings.permissionLevel !== reference.settings.permissionLevel || t.interventions !== 0) {`,`            fixedSettings(t.settings) !== fixedSettings(reference.settings) || t.interventions !== 0) {`);
sub(p,'        if (t.taskHash',`        const arm = attempts[0]!.settings;
        if (arm?.adaptiveThinking !== t.settings.adaptiveThinking || arm?.tools.interface !== t.settings.tools.interface) {
          throw new Error("Mixed optimization settings within one task");
        }
        if (t.taskHash`);
sub(p,'return { currency, baseline, candidate,','return { currency, paid: before.paid, baseline, candidate,');
sub('src/tools/compact.ts','tool.parameters.required.filter','(tool.parameters.required ?? []).filter');
sub('src/tools/compact.ts','Instead of oldText: snapshot:first:last from a numbered read','Instead of oldText: snapshot:first:last from the latest numbered read');
sub('src/tools/compact.ts','if (!extra) return tool;','if (!extra) return tool;');
sub('test/tool-interface.test.ts','  expect(JSON.stringify(fake.requests.at(-1)!.json.messages)).toContain(range);',`  const generated = events.flatMap(e => e.type === "assistant_message" ? (e.message as any).content : [])
    .find(part => part.type === "toolCall" && part.id === "change");
  expect(generated.arguments).toEqual({ path, range, newText: "short" });
  const exact = { path, oldText: "middle".repeat(100), newText: "short" };
  expect(JSON.stringify(generated.arguments).length).toBeLessThan(JSON.stringify(exact).length / 4);
  expect(JSON.stringify(fake.requests.at(-1)!.json.messages)).toContain(range);`);
