import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeCopilot } from "./fake-copilot.ts";
import { startFakeProvider, type FakeProvider, type Script } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 in prices/anthropic.json: $3 input, $15 output, $0.30
// cached-read and $3.75 cache-write per million tokens.
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];
const UNPRICED = ["run", "--provider", "anthropic", "--model", "claude-not-in-the-table", "--permissions", "ask"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

/** Run a whole session and return its id. */
async function session(args: string[], input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.code).toBe(0);
  const file = box.recordFiles().find((f) => !before.has(f))!;
  return basename(file, ".jsonl");
}

const fileOf = (id: string) => join(box.home, "sessions", `${id}.jsonl`);
const rowOf = (output: string, id: string) => output.split("\n").find((line) => line.includes(id)) ?? "";

/** Run a whole Copilot session against a fake Copilot, sharing this test's Quartermaster home, and return its id. */
async function copilotSession(model: string, scripts: Script[], input: string): Promise<string> {
  const copilot = startFakeCopilot();
  try {
    await box.run(["login", "copilot"], "", copilot.env);
    copilot.chat.script(...scripts);
    const before = new Set(box.recordFiles());
    const result = await box.run(["run", "--provider", "copilot", "--model", model, "--permissions", "ask"], input, copilot.env);
    expect(result.stderr).not.toContain("qm: ");
    expect(result.code).toBe(0);
    return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
  } finally {
    await copilot.stop();
  }
}

test("qm sessions lists past sessions newest first with date, folder, provider, model, turns and cost", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } },
    { chunks: ["Two."], usage: { input: 2000, output: 120 } },
    { chunks: ["Three."], usage: { input: 500, output: 50 } },
  );
  const first = await session(SONNET, "alpha\nbeta\n");
  const second = await session(UNPRICED, "gamma\n");

  const result = await box.run(["sessions"]);

  expect(result.code).toBe(0);
  const out = result.stdout;
  // Newest first.
  expect(out.indexOf(second)).toBeGreaterThan(-1);
  expect(out.indexOf(second)).toBeLessThan(out.indexOf(first));

  const start = readFileSync(fileOf(first), "utf8").split("\n")[0]!;
  const startedAt = (JSON.parse(start).time as string).replace("T", " ").slice(0, 16);
  const row = rowOf(out, first);
  expect(row).toContain(startedAt);
  expect(row).toContain(box.work);
  expect(row).toContain("anthropic");
  expect(row).toContain("claude-sonnet-4-5");
  expect(row).toMatch(/\s2\s/);
  // 0.008655 + 0.0078
  expect(row).toContain("$0.016455 (anthropic, USD)");

  const unpriced = rowOf(out, second);
  expect(unpriced).toContain("claude-not-in-the-table");
  expect(unpriced).toMatch(/\s1\s/);
  expect(unpriced).toContain("unknown (1 turn at an unknown price, anthropic)");
  expect(unpriced).not.toContain("$");
});

test("qm sessions --limit shows only the newest sessions and totals their costs", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 500, output: 50 } },
    { chunks: ["Two."], usage: { input: 1000, output: 200 } },
    { chunks: ["Three."], usage: { input: 2000, output: 120 } },
  );
  const oldest = await session(UNPRICED, "alpha\n");
  const older = await session(SONNET, "beta\n");
  const newest = await session(SONNET, "gamma\n");

  const limited = await box.run(["sessions", "--limit", "1"]);
  expect(limited.code).toBe(0);
  expect(rowOf(limited.stdout, newest)).toContain("$0.007800 (anthropic, USD)");
  expect(limited.stdout).not.toContain(older);
  expect(limited.stdout).not.toContain(oldest);
  expect(limited.stdout).not.toContain("unknown price");
  expect(limited.stdout).toEndWith("total: $0.007800 (anthropic, USD) over 1 session\nshowing 1 of 3 sessions\n");

  const full = await box.run(["sessions"]);
  expect(full.stdout).toContain("total: $0.013800 (anthropic, USD) over 2 sessions");
  expect(full.stdout).toContain("unknown price");
  for (const limit of ["3", "4"]) {
    const untruncated = await box.run(["sessions", "--limit", limit]);
    expect(untruncated.code).toBe(0);
    expect(untruncated.stdout).toBe(full.stdout);
  }
});

test("qm sessions --limit rejects missing and invalid limits with usage", async () => {
  for (const args of [[], ["0"], ["-1"], ["1.5"], ["abc"], [""], ["1e2"], ["0x10"], ["9007199254740992"], ["1", "extra"]]) {
    const result = await box.run(["sessions", "--limit", ...args]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("qm: usage: qm sessions [--limit <n>]");
  }
});

test("costs in the list keep their provider and unit, and different providers are never added together", async () => {
  fake.script({ chunks: ["One."], usage: { input: 1000, output: 200 } }, { chunks: ["Two."], usage: { input: 2000, output: 120 } });
  const a = await session(SONNET, "alpha\n");
  const b = await session(SONNET, "beta\n");
  // Real Copilot sessions, priced from prices/copilot.json (claude-sonnet-4.6:
  // 300 input and 1,500 output credits per million tokens, $0.01 a credit).
  const c = await copilotSession("claude-sonnet-4.6", [{ chunks: ["One."], usage: { input: 1000, output: 200 } }], "gamma\n");
  const d = await copilotSession("claude-sonnet-4.6", [{ chunks: ["Two."], usage: { input: 2000, output: 120 } }], "delta\n");

  const result = await box.run(["sessions"]);

  expect(result.code).toBe(0);
  // (1000*3 + 200*15) / 1e6 = 0.006 ; (2000*3 + 120*15) / 1e6 = 0.0078
  expect(rowOf(result.stdout, a)).toContain("$0.006000 (anthropic, USD)");
  expect(rowOf(result.stdout, b)).toContain("$0.007800 (anthropic, USD)");
  // (1000*300 + 200*1500) / 1e6 = 0.6 credits ; (2000*300 + 120*1500) / 1e6 = 0.78 credits
  expect(rowOf(result.stdout, c)).toContain("copilot");
  expect(rowOf(result.stdout, c)).toContain("0.600000 (copilot, credits) = $0.006000 (copilot, USD)");
  expect(rowOf(result.stdout, d)).toContain("0.780000 (copilot, credits) = $0.007800 (copilot, USD)");
  // Totals are given per provider and unit, never across them, even where both are in dollars.
  expect(result.stdout).toContain("total: $0.013800 (anthropic, USD) over 2 sessions");
  expect(result.stdout).toContain("total: 1.380000 (copilot, credits) = $0.013800 (copilot, USD) over 2 sessions");
  expect(result.stdout).not.toContain("0.027600");

  // The per-turn table of a Copilot session shows both units too.
  const table = await box.run(["cost", c]);
  expect(table.stdout).toContain("(copilot, claude-sonnet-4.6)");
  expect(table.stdout.split("\n").find((l) => /^\s*total\s/.test(l))).toContain("0.600000 (copilot, credits) = $0.006000 (copilot, USD)");
}, 30_000);

test("qm cost prints one row per turn with its tokens and cost, and a total row", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } },
    { chunks: ["Two."], usage: { input: 2000, output: 120 } },
  );
  const id = await session(SONNET, "alpha\nbeta\n");

  // A prefix that fits one session is enough.
  const result = await box.run(["cost", id.slice(0, 18)]);

  expect(result.code).toBe(0);
  const lines = result.stdout.split("\n");
  expect(result.stdout).toContain(id);
  expect(result.stdout).toContain("claude-sonnet-4-5");
  const header = lines.find((l) => l.includes("input"))!;
  for (const column of ["turn", "input", "output", "cached-read", "cache-write", "cost"]) expect(header).toContain(column);

  const turn1 = lines.find((l) => /^\s*1\s/.test(l))!;
  expect(turn1.trim().split(/\s+/).slice(0, 6)).toEqual(["1", "1,000", "200", "5,100", "300", "$0.008655"]);
  expect(turn1).toContain("$0.008655 (anthropic, USD)");
  const turn2 = lines.find((l) => /^\s*2\s/.test(l))!;
  expect(turn2.trim().split(/\s+/).slice(0, 6)).toEqual(["2", "2,000", "120", "0", "0", "$0.007800"]);
  const total = lines.find((l) => /^\s*total\s/.test(l))!;
  expect(total.trim().split(/\s+/).slice(0, 6)).toEqual(["total", "3,000", "320", "5,100", "300", "$0.016455"]);
  expect(total).toContain("(anthropic, USD)");
});

test("figures counted locally stay marked in both the list and the cost table", async () => {
  fake.script({ chunks: ["Hi."], usage: null }, { chunks: ["Two."], usage: { input: 2000, output: 120 } });
  const id = await session(SONNET, "hello there\nbeta\n");

  const list = await box.run(["sessions"]);
  expect(rowOf(list.stdout, id)).toContain("counted locally");

  const table = await box.run(["cost", id]);
  const lines = table.stdout.split("\n");
  expect(lines.find((l) => /^\s*1\s/.test(l))).toContain("counted locally");
  expect(lines.find((l) => /^\s*2\s/.test(l))).not.toContain("counted locally");
  expect(lines.find((l) => /^\s*total\s/.test(l))).toContain("counted locally");
});

test("a record with a torn last line, from a session that was killed, still lists and prints", async () => {
  fake.script({ chunks: ["One."], usage: { input: 1000, output: 200 } }, { chunks: ["Two."], usage: { input: 2000, output: 120 } });
  const done = await session(SONNET, "alpha\n");

  // A second session is killed after its first turn, so it has no session_end.
  const before = new Set(box.recordFiles());
  const child = box.spawn(SONNET, env);
  child.stdin.write("beta\n");
  await child.stdin.flush();
  const file = await (async () => {
    for (let i = 0; i < 200; i++) {
      const found = box.recordFiles().find((f) => !before.has(f));
      if (found && readFileSync(found, "utf8").includes('"type":"turn_usage"')) return found;
      await Bun.sleep(50);
    }
    throw new Error("the session never finished its turn");
  })();
  child.kill();
  await child.exited;
  // The process died part way through writing an event.
  appendFileSync(file, '{"seq":99,"time":"2026-12-08T00:00:00.000Z","type":"assist');
  const killed = basename(file, ".jsonl");
  expect(readFileSync(file, "utf8")).not.toContain("session_end");

  const list = await box.run(["sessions"]);
  expect(list.code).toBe(0);
  expect(rowOf(list.stdout, done)).toContain("$0.006000 (anthropic, USD)");
  const row = rowOf(list.stdout, killed);
  expect(row).toContain("claude-sonnet-4-5");
  expect(row).toContain("$0.007800 (anthropic, USD)");
  expect(row).toContain("interrupted");
  expect(rowOf(list.stdout, done)).not.toContain("interrupted");

  const table = await box.run(["cost", killed]);
  expect(table.code).toBe(0);
  expect(table.stdout.split("\n").find((l) => /^\s*total\s/.test(l))).toContain("$0.007800");
  expect(table.stderr).toContain("no session_end");
  expect(table.stderr).toContain("1 unreadable line");
});

test("with no sessions the list says so, and an unknown session is a clear error", async () => {
  const empty = await box.run(["sessions"]);
  expect(empty.code).toBe(0);
  expect(empty.stdout).toContain("No sessions");

  mkdirSync(join(box.home, "sessions"), { recursive: true });
  const missing = await box.run(["cost", "20000101-000000-nosuch"]);
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain("no session");
});
