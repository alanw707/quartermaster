import {sub,add} from './sub.mjs';
sub('src/tools/edit.ts',`      const count = before.split(oldText).length - 1;
      if (count > 1) {
        throw new Error(\x60The text to replace occurs \x24{count} times in`, `      // split misses overlapping occurrences (e.g. lines 1–2 and 2–3 in a/a/a).
      if (before.indexOf(oldText, at + 1) !== -1) {
        throw new Error(\x60The text to replace occurs more than once in`);
sub('src/checkpoints/recover.ts','text.split(call.args.oldText).length === 2','text.indexOf(call.args.oldText, at + 1) === -1');
sub('ui/components/tool-card.tsx','  if (name === "edit") return <LineDiff','  if (name === "edit" && a.range !== undefined) return <p class="note">Unresolved edit range</p>;\n  if (name === "edit") return <LineDiff');
sub('ui/components/tool-card.tsx','  if (name === "edit") return diffCounts','  if (name === "edit" && args.range !== undefined) return undefined;\n  if (name === "edit") return diffCounts');
sub('src/tools/compact.ts','after a full list:', 'after a full list in this run (resend after resume):');
sub('docs/adr/0023-workers-are-sessions-linked-to-a-tool-call.md','resolved once per call; `started_from.prompt`','resolved once per call. With `tools.interface=compact`, the built-in frame is replaced by `WORKER-COMPACT.md` only when there is no project or user `WORKER.md` override; `started_from.prompt`');
const task='src/eval/task.ts';
sub(task,'  prompt: string;','  prompt: string;\n  recoveryPrompt?: string;');
sub(task,'"revision", "prompt", "checks"','"revision", "prompt", "recoveryPrompt", "checks"');
sub(task,'  if (v.checks !== undefined) {','  if (v.recoveryPrompt !== undefined && (typeof v.recoveryPrompt !== "string" || !v.recoveryPrompt.trim())) return \'has an empty or invalid "recoveryPrompt"\';\n  if (v.checks !== undefined) {');
sub(task,'    prompt: v.prompt,','    prompt: v.prompt,\n    ...(v.recoveryPrompt ? { recoveryPrompt: v.recoveryPrompt } : {}),');
const p='src/eval/run.ts';
sub(p,'import { qmHome,','import { gitInfo } from "../workspace.ts";\nimport { qmHome,');
sub(p,'accounting?: { complete: boolean;', 'accounting?: { revision: string | null; complete: boolean;');
sub(p,'  const at = { ...base, worktree };','  const revision = (await gitInfo(worktree))?.head ?? null;\n  const at = { ...base, worktree };');
sub(p,'    turnOk = await session.turn(task.prompt);',`    turnOk = await session.turn(task.prompt);
    // Both arms get the same optional, task-hashed recovery opportunity.
    if (turnOk && !timedOut && !session.ended && !session.lastTurnInterrupted && task.recoveryPrompt &&
        session.verdict().checks.some(check => check.required && check.outcome === "fail-new" && !check.latest?.baseline)) {
      turnOk = await session.turn(task.recoveryPrompt);
    }`);
sub(p,'const accounting = { complete: true,','const accounting = { revision, complete: true,');
sub(p,'event.type === "request_failed" && event.sent !== false','event.type === "request_failed" && event.sent !== false && ![400, 401, 403, 404, 413, 429].includes(Number(event.status))');
const g='src/eval/efficiency.ts';
sub(g,'  const regressions: string[] = [];',`  if (before.paid !== after.paid || before.harness.commit !== after.harness.commit || before.harness.version !== after.harness.version) {
    throw new Error("Use the same harness build and billing conditions");
  }
  const regressions: string[] = [];`);
sub(g,'    let spend = 0,','    let cached = 0, spend = 0,');
sub(g,'        if (t.taskHash',`        const reference = before.trials.find(r => r.task === t.task);
        if (!t.accounting?.revision || t.accounting.revision !== reference?.accounting?.revision || !reference.settings || !t.settings ||
            t.settings.thinking !== reference.settings.thinking || JSON.stringify(t.settings.checks) !== JSON.stringify(reference.settings.checks) ||
            t.settings.permissionLevel !== reference.settings.permissionLevel || t.interventions !== 0) {
          throw new Error(\x60Unmatched revision, checks, permissions or effort: \x24{task.name}\x60);
        }
        if (t.taskHash`);
sub(g,'!t.checks?.some(c => c.required && c.outcome === "pass")','!t.checks?.some(c => c.required) || t.checks.some(c => c.required && c.outcome !== "pass")');
sub(g,'        input += t.tokens.input','        cached += t.tokens.cacheRead;\n        input += t.tokens.input');
sub(g,'durationMs, input, output, spend','durationMs, input, cached, output, spend');
sub(g,'outputReduction < minimumReduction','outputReduction + Number.EPSILON < minimumReduction');
sub('test/efficiency.test.ts','import { totalsOf,','import { DEFAULT_SETTINGS } from "../src/settings.ts";\nimport { totalsOf,');
sub('test/efficiency.test.ts','accounting: { complete: true,','settings: structuredClone(DEFAULT_SETTINGS), accounting: { revision: "a", complete: true,');
sub('test/efficiency.test.ts','(r: RunFile) => r.trials.pop(),','(r: RunFile) => r.trials.pop(), (r: RunFile) => r.trials[0]!.settings!.thinking = "off",\n    (r: RunFile) => r.trials[0]!.accounting!.revision = "b", (r: RunFile) => r.trials[0]!.checks![0]!.outcome = "fail-new",');
