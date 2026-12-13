import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { loginToFakeCodex, startFakeCodex } from "./fake-codex.ts";
import { startFakeCopilot } from "./fake-copilot.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox } from "./harness.ts";

/**
 * Session Chains (ticket 08): sessions linked by Handoffs, followed backwards
 * through `started_from` and forwards by scanning records, and costed per
 * session and per chain, one total per provider and unit.
 *
 * The chain: A (anthropic) hands off to B (anthropic) through `qm run`; B
 * drafts a Handoff that is quit, left unstarted. C (Copilot, credits) and D
 * (Codex, notional dollars) are real `qm run` sessions joined on by writing
 * a `started_from` into their records, since starting on another provider
 * from `qm run` is ticket 04's.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const HANDOFF = "## Goal\nRename the widget.\n\n## Next steps\nRename it.";

let box: Sandbox;
let A: string, B: string, C: string, D: string;
/** A session started from GONE, which has no record; BROKEN is the notice for it. */
let X: string, BROKEN: string;
const GONE = "20260101-000000-gone";
/** `qm sessions` before C was joined to B: B's Handoff was not started then. */
let sessionsBeforeJoin: string;

const fileOf = (id: string) => join(box.home, "sessions", `${id}.jsonl`);
const rowOf = (output: string, id: string) => output.split("\n").find((line) => line.includes(id) && line.indexOf(id) < 40) ?? "";

/** The ids of records that appeared while `action` ran. */
async function newRecords(action: () => Promise<unknown>): Promise<string[]> {
  const before = new Set(box.recordFiles());
  await Bun.sleep(1100);
  await action();
  return box.recordFiles().filter((f) => !before.has(f)).map((f) => basename(f, ".jsonl"));
}

/** Write `started_from` into a record right after its `session_start`, as a start from a Handoff would have. */
function joinTo(id: string, from: string, text = HANDOFF): void {
  const lines = readFileSync(fileOf(id), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
  const startedFrom = { seq: 1, time: lines[0].time, type: "started_from", sessionId: from, text };
  const shifted = lines.slice(1).map((e) => ({ ...e, seq: e.seq + 1 }));
  writeFileSync(fileOf(id), [lines[0], startedFrom, ...shifted].map((e) => JSON.stringify(e)).join("\n") + "\n");
}

beforeAll(async () => {
  box = sandbox();

  // A and B: claude-sonnet-4-5, $3 input and $15 output per million tokens.
  const anthropic = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], KEY + "\n");
    anthropic.script(
      { chunks: ["Found it."], usage: { input: 1000, output: 100 } }, // A turn 1: $0.004500
      { chunks: [HANDOFF], usage: { input: 2000, output: 200 } }, // A turn 2, drafting: $0.009000
      { chunks: ["Renaming."], usage: { input: 1000, output: 100 } }, // B turn 1: $0.004500
      { chunks: [HANDOFF], usage: { input: 1000, output: 100 } }, // B turn 2, drafting: $0.004500
    );
    const ids = await newRecords(() =>
      box.run(
        ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "allow-edits"],
        // "s", then the four start settings at their defaults.
        "find the widget\n/handoff\ns\n\n\n\n\n/handoff\nq\n",
        { QM_ANTHROPIC_BASE_URL: anthropic.url },
      ),
    );
    expect(ids).toHaveLength(2);
    const startedFrom = (id: string) => readFileSync(fileOf(id), "utf8").includes('"type":"started_from"');
    A = ids.find((id) => !startedFrom(id))!;
    B = ids.find(startedFrom)!;
  } finally {
    await anthropic.stop();
  }

  sessionsBeforeJoin = (await box.run(["sessions"])).stdout;

  // C: Copilot's claude-sonnet-4.6, 300 credits input and 1,500 output per million tokens.
  const copilot = startFakeCopilot();
  try {
    await box.run(["login", "copilot"], "", copilot.env);
    copilot.chat.script({ chunks: ["Renamed."], usage: { input: 1000, output: 100 } }); // 0.45 credits = $0.0045
    C = (await newRecords(() => box.run(["run", "--provider", "copilot", "--model", "claude-sonnet-4.6"], "go on\n", copilot.env)))[0]!;
  } finally {
    await copilot.stop();
  }
  joinTo(C!, B);

  // D: Codex's gpt-5.4, notional: $2.50 input and $15 output per million tokens.
  const codex = startFakeCodex();
  try {
    await loginToFakeCodex(box, codex);
    codex.chat.script({ chunks: ["Checked."], usage: { input: 1000, output: 100 } }); // $0.004 notional
    D = (await newRecords(() => box.run(["run", "--provider", "codex", "--model", "gpt-5.4"], "check it\n", codex.env)))[0]!;
  } finally {
    codex.chat.release();
    await codex.stop();
  }
  joinTo(D!, C!);

  // X: a session whose started_from names a session with no record.
  const anthropicAgain = startFakeProvider();
  try {
    anthropicAgain.script({ chunks: ["Hello."], usage: { input: 1000, output: 100 } });
    X = (await newRecords(() => box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "hi\n", { QM_ANTHROPIC_BASE_URL: anthropicAgain.url })))[0]!;
  } finally {
    await anthropicAgain.stop();
  }
  joinTo(X, GONE);
  BROKEN = `session ${X} was started from session ${GONE}, whose record is missing; the chain starts here.`;
}, 60_000);

afterAll(() => box.cleanup());

describe("qm cost --chain", () => {
  test("prints every session's turns in chain order, with per-session subtotals and one total per provider and unit", async () => {
    // From the middle of the chain: the whole chain is printed, from its start.
    const result = await box.run(["cost", C, "--chain"]);

    expect(result.code).toBe(0);
    const out = result.stdout;
    const at = (id: string) => out.indexOf(`Session ${id}`);
    for (const id of [A, B, C, D]) expect(at(id)).toBeGreaterThan(-1);
    expect(at(A)).toBeLessThan(at(B));
    expect(at(B)).toBeLessThan(at(C));
    expect(at(C)).toBeLessThan(at(D));

    const subtotals = out.split("\n").filter((l) => /^\s*subtotal\s/.test(l));
    expect(subtotals).toHaveLength(4);
    expect(subtotals[0]!.trim().split(/\s+/).slice(0, 6)).toEqual(["subtotal", "3,000", "300", "0", "0", "$0.013500"]);
    expect(subtotals[1]).toContain("$0.009000 (anthropic, USD)");
    expect(subtotals[2]).toContain("0.450000 (copilot, credits) = $0.004500 (copilot, USD)");
    expect(subtotals[3]).toContain("$0.004000 (codex, USD, notional)");
    // Each session's turns are its own, numbered from 1.
    const section = out.slice(at(B), at(C));
    expect(section).toMatch(/\n\s*1\s+1,000\s+100\s/);
    expect(section).toMatch(/\n\s*2\s+1,000\s+100\s/);

    // One total per provider and unit, never summed across them; notional apart.
    const totals = out.slice(out.indexOf("Chain of 4 sessions"));
    expect(totals).toContain("total: $0.022500 (anthropic, USD) over 2 sessions");
    expect(totals).toContain("total: 0.450000 (copilot, credits) = $0.004500 (copilot, USD) over 1 session");
    expect(totals).toContain("total: $0.004000 (codex, USD, notional) over 1 session");
    // Nothing adds the three: 0.0225 + 0.0045 = 0.027, + 0.004 = 0.031.
    expect(out).not.toContain("0.027000");
    expect(out).not.toContain("0.031000");
    expect(out).not.toContain("0.026500");
  });

  test("a session started from a missing record begins the chain, with a notice", async () => {
    const result = await box.run(["cost", X, "--chain"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Chain of 1 session");
    expect(result.stdout).toContain(`Session ${X}`);
    expect(result.stderr).toContain(`qm: note: ${BROKEN}`);
  });
});

describe("qm sessions", () => {
  test("shows the session each one was started from, and marks a Handoff not started", async () => {
    const before = sessionsBeforeJoin;
    expect(before.split("\n")[0]).toContain("from");
    expect(rowOf(before, B)).toContain(A);
    expect(rowOf(before, B)).toContain("Handoff not started");
    expect(rowOf(before, A)).not.toContain("Handoff not started");

    const after = (await box.run(["sessions"])).stdout;
    expect(rowOf(after, C)).toContain(B);
    expect(rowOf(after, D)).toContain(C);
    expect(rowOf(after, B)).not.toContain("Handoff not started");
    expect(rowOf(after, A)).not.toContain(B);
  });
});

describe("the serve API", () => {
  test("GET /api/sessions/:id/chain gives the chain in order, the links either side, and the same figures as qm cost --chain", async () => {
    const core = await serve(box);
    try {
      expect((await fetch(`${core.address}/api/sessions/${B}/chain`)).status).toBe(401);

      const chain = await core.json(`/api/sessions/${B}/chain`);
      expect(chain.sessions.map((s: any) => s.session.id)).toEqual([A, B, C, D]);
      expect(chain.previous).toBe(A);
      expect(chain.next).toBe(C);
      expect(chain.coverage).toMatchObject({ replies: 6, pricedReplies: 6, tokens: 7700, pricedTokens: 7700, notionalReplies: 1 });
      expect(chain.sessions[0].total.costText).toBe("$0.013500 (anthropic, USD)");
      expect(chain.sessions[2].total.costText).toBe("0.450000 (copilot, credits) = $0.004500 (copilot, USD)");
      expect(chain.sessions[3].turns).toHaveLength(1);
      expect(chain.notices).toEqual([]);

      const cli = (await box.run(["cost", B, "--chain"])).stdout;
      expect(chain.totals).toHaveLength(3);
      for (const total of chain.totals) expect(cli).toContain(total.text);
      expect(chain.totals.find((t: any) => t.provider === "codex")).toMatchObject({ unit: "USD", notional: true, sessions: 1 });

      const ends = [await core.json(`/api/sessions/${A}/chain`), await core.json(`/api/sessions/${D}/chain`)];
      expect(ends[0].previous).toBeNull();
      expect(ends[0].next).toBe(B);
      expect(ends[1].previous).toBe(C);
      expect(ends[1].next).toBeNull();

      const list = await core.json("/api/sessions");
      const entry = (id: string) => list.sessions.find((s: any) => s.id === id);
      expect(entry(C).from).toBe(B);
      expect(entry(A).from).toBeUndefined();
      expect(entry(B).handoffNotStarted).toBe(false);
      expect(entry(B).statusText).toBe("ended");

      const broken = await core.json(`/api/sessions/${X}/chain`);
      expect(broken.sessions.map((s: any) => s.session.id)).toEqual([X]);
      expect(broken).toMatchObject({ position: 1, previous: null, next: null, notices: [BROKEN] });
      expect(chain.position).toBe(2);
    } finally {
      await core.stop();
    }
  });
});
