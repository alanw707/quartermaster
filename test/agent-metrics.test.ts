import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { agentReport } from "../src/agents/metrics.ts";
import { indexedSession } from "../src/sessions.ts";
import { sandbox } from "./harness.ts";

test("300 workers: follow-ups, missing chiefs, later decisions, mixed prices and indexed privacy", () => {
  const box = sandbox();
  const now = Date.parse("2026-12-15T00:00:00Z");
  const files: string[] = [];
  const save = (id: string, events: object[], old = false) => {
    const path = join(box.work, `${id}.jsonl`);
    files.push(path);
    writeFileSync(path, events.map((event, seq) => JSON.stringify({ seq, time: new Date(now - (old ? 40 : 1) * 86400000 + seq * 1000).toISOString(), ...event })).join("\n") + "\n");
  };
  try {
    for (let i = 0; i < 300; i++) save(`w${i}`, [
      { type: "session_start", sessionId: `w${i}`, provider: "test", model: "a", ...(i < 298 ? { agent: { name: "developer", instructions: "private-marker" } } : {}) },
      { type: "started_from", kind: "brief", chief: "gone", access: "write" },
      { type: "permission", decision: "denied", arguments: "private-marker" },
      { type: "turn_usage", provider: "test", model: "a", requests: 1, tokens: { input: 10, output: 3, cacheRead: 5, cacheWrite: 2 },
        cost: i >= 298 ? null : { provider: "test", unit: i ? "USD" : "credits", amount: 1 } },
      ...(i === 2 ? [{ type: "worker_report", failed: true }] : []),
      { type: "worker_report", changedFiles: 1, text: "private-marker", failed: i === 3 },
      { type: "session_end" },
    ], i === 299);
    save("successor", [{ type: "session_start", sessionId: "successor" }, { type: "started_from", kind: "handoff", sessionId: "gone" },
      { type: "worker_accepted", workerId: "w0", files: [{ result: "applied" }] },
      { type: "worker_discarded", workerId: "w1" }]);
    const report = agentReport(30, now, files);
    expect(report.rows[0]).toMatchObject({ agent: "developer", jobs: 298, finished: 297, failed: 1, accepted: 1, discarded: 1, sentBack: 1,
      undecided: 296, refused: 298, tokensPerJob: 20, costPerJob: null });
    expect(report.rows[0]!.costs).toHaveLength(2);
    expect(report.rows[1]).toMatchObject({ agent: null, jobs: 1, costPerJob: null, unpriced: 1 });
    expect(agentReport(null, now, files).rows[1]!.jobs).toBe(2);
    const cache = indexedSession(files[0]!).index;
    expect(JSON.stringify(cache.facts)).not.toContain("private-marker");
    expect(agentReport(30, now, files)).toEqual(report);
    expect(indexedSession(files[0]!).index).toBe(cache);
  } finally { box.cleanup(); }
});

test("estimates require ten on each side, charge the chief once, and price cached input separately", async () => {
  const box = sandbox();
  const files: string[] = [];
  const save = (id: string, events: object[]) => {
    const path = join(box.work, `${id}.jsonl`);
    if (!files.includes(path)) files.push(path);
    writeFileSync(path, events.map((event, seq) => JSON.stringify({ seq, time: "2026-12-15T00:00:00Z", ...event })).join("\n") + "\n");
  };
  const turn = { type: "turn_usage", provider: "anthropic", model: "claude-sonnet-4-5", requests: 2,
    tokens: { input: 0, output: 0, cacheRead: 1000, cacheWrite: 0 }, cost: { provider: "anthropic", unit: "USD", amount: 0.001 } };
  const chief = (model: string) => save("chief", [
    { type: "session_start", sessionId: "chief", provider: "anthropic", model, agentSizes: { overhead: 40 } }, turn,
  ]);
  const estimate = () => agentReport(null, Date.now(), files).rows.find(r => r.agent === "explorer")!.estimates;
  try {
    chief(turn.model);
    for (let i = 0; i < 20; i++) {
      const named = i < 10;
      save(`w${i}`, [
        { type: "session_start", sessionId: `w${i}`, ...(named ? { agent: { name: "explorer" } } : {}),
          agentSizes: { tools: named ? 80 : 120, skills: named ? 12 : 0, ordinaryTools: 120, ordinarySkills: 0, text: "private-marker" } },
        { type: "started_from", kind: "brief", chief: "chief" }, turn, { type: "worker_report", changedFiles: 0 },
      ]);
      if (i === 18) expect(estimate()).toBeNull();
    }
    expect(estimate()).toMatchObject({ jobs: 10, ordinaryJobs: 10, tokensNotSent: 120 });
    expect(estimate()?.chiefModelSavings?.amount).toBeCloseTo(-0.007, 8);
    expect(JSON.stringify(indexedSession(files[1]!).index.facts)).not.toContain("private-marker");
    chief("missing-price");
    expect(estimate()).toMatchObject({ tokensNotSent: 120, chiefModelSavings: null });
    // Legacy parent interrupts saved only the final session reason.
    const path = files.find(file => file.endsWith("w0.jsonl"))!;
    const lines = await Bun.file(path).text();
    writeFileSync(path, lines + JSON.stringify({ type: "session_end", reason: "interrupt", seq: 4, time: "2026-12-15T00:00:01Z" }) + "\n");
    const interrupted = agentReport(null, Date.now(), files).rows.find(r => r.agent === "explorer")!;
    expect(interrupted).toMatchObject({ finished: 9, stopped: 1, tokens: 10000, estimates: null });
    writeFileSync(path, lines);
    files.shift();
    expect(estimate()).toBeNull();
  } finally { box.cleanup(); }
});

test("lead usage spans handoffs and excludes ordinary sessions, workers, and turns outside the period", () => {
  const box = sandbox();
  const now = Date.parse("2026-12-15T00:00:00Z");
  try {
    const files = ["lead", "next", "plain", "worker"].map(id => {
      const path = join(box.work, id + ".jsonl");
      const turn = { type: "turn_usage", provider: "codex", requests: 2,
        tokens: { input: 9, output: 3, cacheRead: 7, cacheWrite: 1 },
        cost: id === "next" ? null : { provider: "codex", unit: "USD", amount: 1, notional: true } };
      const events = [{ type: "session_start", sessionId: id, ...(id !== "plain" ? { bot: "quartermaster" } : {}) },
        ...(id === "worker" ? [{ type: "started_from", kind: "brief", chief: "lead", access: "read" }] :
          id === "next" ? [{ type: "started_from", sessionId: "lead", autoContinueCount: 0 }] : []),
        { ...turn, time: "2026-10-01T00:00:00Z" }, turn];
      writeFileSync(path, events.map((e, seq) => JSON.stringify({ seq, time: new Date(now - 1000).toISOString(), ...e })).join("\n") + "\n");
      return path;
    });
    const lead = agentReport(30, now, files).lead;
    expect(lead).toEqual({ sessions: 2, requests: 4, tokens: 40, unpriced: 1,
      costs: [{ provider: "codex", unit: "USD", amount: 1, notional: true }] });
    expect(agentReport(null, now, files).lead.tokens).toBe(80);
    // Simulate a persisted index created before the lead flag was stored.
    delete indexedSession(files[0]!).index.facts[0]!.lead;
    expect(agentReport(30, now, files).lead).toEqual(lead);
  } finally { box.cleanup(); }
});

test("qm agents supports JSON, a bounded date range and mutually exclusive switches", async () => {
  const box = sandbox();
  try {
    const result = await box.run(["agents", "--days", "7", "--json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ days: 7, rows: [] });
    expect((await box.run(["agents", "--all", "--days", "2"])).code).toBe(1);
  } finally { box.cleanup(); }
});
