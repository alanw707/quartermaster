import {sub} from './sub.mjs';
const r='src/runner.ts';
sub(r,'  private reportDue: boolean;', '  private reportDue: boolean;\n  private readonly pendingChecks = new Set<string>();');
sub(r,'    this.settings = options.settings ?? loadSettings(recorded?.cwd ?? options.cwd);',`    const loaded = options.settings ?? loadSettings(recorded?.cwd ?? options.cwd);
    // Keep session-scoped opt-ins fixed, including the interface inherited by workers.
    this.settings = recorded ? { ...loaded, settings: { ...loaded.settings, adaptiveThinking: recorded.adaptiveThinking,
      tools: { ...loaded.settings.tools, interface: recorded.toolInterface } } } : loaded;`);
sub(r,'type Recorded = {',`type Recorded = {
  adaptiveThinking: boolean;
  toolInterface: import("./settings.ts").ToolInterface;`);
sub(r,'  const startedFrom = events.find((event) => event.type === "started_from");',`  const saved = start.settings as Partial<import("./settings.ts").Settings> | undefined;
  const startedFrom = events.find((event) => event.type === "started_from");`);
sub(r,'    masking: recordedMasking(start),',`    adaptiveThinking: saved?.adaptiveThinking === true,
    toolInterface: saved?.tools?.interface ?? "default",
    masking: recordedMasking(start),`);
sub(r,'    this.reportDue = earlier !== undefined && checks.tellModel && checks.list.length > 0 && reportDueIn(earlier);',`    this.reportDue = earlier !== undefined && checks.tellModel && checks.list.length > 0 && reportDueIn(earlier);
    if (this.reportDue && earlier) {
      for (let i = earlier.length - 1; i >= 0; i--) {
        const event = earlier[i]!;
        if (event.type === "checks_reported") break;
        if (event.type === "check_run" && !event.baseline) this.pendingChecks.add(String(event.name));
      }
    }`);
sub(r,'    this.record.append("check_run", fields);','    this.record.append("check_run", fields);\n    if (!baseline) this.pendingChecks.add(check.name);');
sub(r,'reported.checks.some(check => check.required &&','reported.checks.some(check => this.pendingChecks.has(check.name) && check.required &&');
sub(r,'    this.record.append("checks_reported", { verdict: reported });','    this.pendingChecks.clear();\n    this.record.append("checks_reported", { verdict: reported });');
sub('src/tools/edit.ts',`      if (before.indexOf(oldText, at + 1) !== -1) {
        throw new Error(\x60The text to replace occurs more than once in`, `      let count = 1;
      for (let next = before.indexOf(oldText, at + 1); next !== -1; next = before.indexOf(oldText, next + 1)) count++;
      if (count > 1) {
        throw new Error(\x60The text to replace occurs \x24{count} times in`);
const p='src/eval/efficiency.ts';
sub(p,'  let currency: string | undefined;','  let currency: string | undefined;\n  const sessions = new Set<string>();');
sub(p,'        const cost = t.cost[0]!;',`        if (typeof t.sessionId !== "string" || !t.sessionId.trim() || sessions.has(t.sessionId)) throw new Error("Missing or duplicate session evidence");
        sessions.add(t.sessionId);
        const cost = t.cost[0]!;
        const parts = [cost.input, cost.output, cost.cacheRead, cost.cacheWrite];
        if (typeof cost.unit !== "string" || !cost.unit.trim() || typeof cost.provider !== "string" || !cost.provider.trim() || cost.provider !== run.provider ||
            !parts.every(n => Number.isFinite(n) && n >= 0) || Math.abs(parts.reduce((a, b) => a + b, 0) - cost.amount) > 1e-10 * Math.max(1, cost.amount)) {
          throw new Error("Missing or inconsistent cost evidence");
        }`);
