import {sub,add} from './sub.mjs';
sub('src/settings.ts','  thinking: ThinkingSetting;',`  thinking: ThinkingSetting;
  /** Allow one step more reasoning on the turn receiving a new required failure. */
  adaptiveThinking: boolean;`);
sub('src/settings.ts','  thinking: "medium",','  thinking: "medium",\n  adaptiveThinking: false,');
sub('src/settings.ts','  thinking: (v) =>','  adaptiveThinking: boolean,\n  thinking: (v) =>');
const p='src/runner.ts';
sub(p,'import { isThinkingSetting, TOOL_NAMES','import { isThinkingSetting, THINKING_LEVELS, TOOL_NAMES');
sub(p,'    this.record.append("checks_reported", { verdict: reported });',`    if (this.settings.settings.adaptiveThinking && this.model.reasoning && this.thinking !== "off" &&
        reported.checks.some(check => check.required && check.outcome === "fail-new" && !check.reused)) {
      const supported = this.connection.thinkingLevels;
      const next = supported.includes(this.thinking) && THINKING_LEVELS.slice(THINKING_LEVELS.indexOf(this.thinking) + 1).find(level => supported.includes(level));
      if (next) reported.boost = { from: this.thinking, to: next };
    }
    this.record.append("checks_reported", { verdict: reported });`);
sub(p,'    const loopConfig = (): Parameters<typeof runAgentLoop>[2] => ({',`    // A fallback may use different levels. Never carry a boost to another connection.
    const initialConnection = this.connection;
    const effort = () => this.connection === initialConnection ? report?.reported.boost?.to ?? this.thinking : this.thinking;
    const loopConfig = (): Parameters<typeof runAgentLoop>[2] => ({`);
sub(p,'...(this.model.reasoning && this.thinking !== "off" ? { reasoning: this.thinking } : {}),','...(this.model.reasoning && this.thinking !== "off" ? { reasoning: effort() as Exclude<ThinkingSetting, "off"> } : {}),');
const n='src/checks/notice.ts';
sub(n,'import type { SessionEvent }','import type { ThinkingSetting } from "../settings.ts";\nimport type { SessionEvent }');
sub(n,'export type ReportedVerdict = { verified:', 'export type ReportedVerdict = { boost?: { from: ThinkingSetting; to: ThinkingSetting }; verified:');
sub(n,'Pick<ReportedVerdict, "verified" | "whyNot">','Pick<ReportedVerdict, "verified" | "whyNot" | "boost">');
sub(n,'  return reported.verified ? "Checks told', '  const words = reported.verified ? "Checks told');
sub(n,'\n}\n\n/** A `checks_reported` event\'s verdict',`\n  return reported.boost ? words + " · thinking " + reported.boost.from + " → " + reported.boost.to + " for this turn" : words;
}

/** A \x60checks_reported\x60 event's verdict`);
sub(n,'return { verified: found.verified,','return { ...(found.boost ? { boost: found.boost } : {}), verified: found.verified,');
sub('ui/views/settings.tsx','"thinking": "Thinking level",','"thinking": "Thinking level", "adaptiveThinking": "Boost thinking after a failed required check",');
sub('ui/views/settings.tsx','|thinking$|','|thinking$|adaptiveThinking$|');
sub('ui/views/settings.tsx','        {row.key === "desktop.autoCollapseOutput"',`        {row.key === "adaptiveThinking" && <p class="setting-help">Use one higher supported level for the turn receiving a new required check failure. May cost more. Off stays off.</p>}
        {row.key === "tools.interface" && <p class="setting-help">Compact lets new sessions reuse numbered read ranges and update task status without repeating titles.</p>}
        {row.key === "desktop.autoCollapseOutput"`);
add('test/checks-auto.test.ts',`
test("adaptive thinking raises only the correction turn and retains the chosen baseline", async () => {
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: [STATUS], thinking: "low", adaptiveThinking: true }));
  fake.script(call("w1", "write", { path: "broken.txt", content: "oops\\n" }), { chunks: ["Wrote it."] }, { chunks: ["Checked."] }, { chunks: ["Done."] });
  const { s, record } = await session();
  await s.turn("break it");
  await s.turn("what now?");
  await s.turn("thanks");
  s.end("user_exit");
  const verdict = record().find(e => e.type === "checks_reported")!.verdict;
  expect(verdict).toMatchObject({ boost: { from: "low", to: "medium" } });
  const budgets = fake.requests.map(r => r.json.thinking.budget_tokens);
  expect(budgets[2]).toBeGreaterThan(budgets[1]);
  expect(budgets[3]).toBe(budgets[1]);
  expect(record().some(e => e.type === "model_changed")).toBe(false);
});
`);
