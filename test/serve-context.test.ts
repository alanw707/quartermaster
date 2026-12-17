import { inspectRequest } from "../src/inspect.ts";
import { rebuildRequest, sha256 } from "../src/requests.ts";
import { contextReport } from "../src/context-report.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeCopilot } from "./fake-copilot.ts";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The Context Usage Report through `qm serve`: for the last successful
 * request of each turn, its context by category against the model's limit,
 * and the largest parts of the session's last request, on records made by
 * real `qm run` sessions against the fake providers.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 has a context limit of 200,000 tokens in the price table.
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

async function session(args: string[], input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

const read = (id: string, path: string) => ({ toolUse: { id, name: "read", input: { path } } });
const sum = (categories: Record<string, number>) => Object.values(categories).reduce((a, b) => a + b, 0);

test("a turn's context is split by category, adding up to the reported total of its last successful request, against the model's limit", async () => {
  fake.script(
    { chunks: ["Reading."], ...read("toolu_r1", "notes.txt"), usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 300, output: 10, cacheRead: 2000, cacheWrite: 100 } },
  );
  const id = await session(SONNET, "read the notes\n");

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);

  expect(report.estimated).toBe(true);
  expect(report.label).toContain("estimated");
  expect(report.limit).toEqual({ tokens: 200000, source: "price_table" });
  expect(report.turns).toHaveLength(1);
  const [turn] = report.turns;
  const latest = await (await core.api(`/api/sessions/${id}/context`, { headers: { Prefer: "return=minimal" } })).json();
  expect(latest).toMatchObject({ deferred: true, largestParts: [], turns: [turn] });
  expect(report.largestParts.length).toBeGreaterThan(0);
  const pinned = (tag: string) => core!.api(`/api/sessions/${id}/context`, { headers: { "If-Match": tag } });
  expect((await pinned((latest as { snapshot: string }).snapshot)).status).toBe(200);
  expect((await pinned('"obsolete"')).status).toBe(412);
  // The turn's last successful request is the second; its reported input total is 300 + 2000 + 100.
  expect(turn).toMatchObject({ turn: 1, request: 2, total: 2400, basis: "reported", countedLocally: false });
  expect(turn.categories.system_prompt).toBe(0);
  expect(turn.categories.base_instructions).toBeGreaterThan(0);
  expect(sum(turn.categories)).toBe(2400);
  for (const category of ["tool_definitions", "user_message", "model_reply", "tool_result"]) expect(turn.categories[category]).toBeGreaterThan(0);
  expect(turn.share).toBeCloseTo(2400 / 200000, 9);
  const events = box.records()[0]!;
  const switched = contextReport([...events, { ...events.at(-1)!, seq: events.at(-1)!.seq + 1,
    type: "model_changed", model: "new", contextLimit: { tokens: 8000 } }]);
  expect(switched.limit.tokens).toBe(8000);
  // A request that was still in flight at shutdown has no response and cannot replace request 1.
  const pending = contextReport(events.slice(0, events.findIndex(e => e.type === "request" && e.index === 2) + 1));
  expect(pending.lastRequest).toBe(1);
  expect(switched.turns[0]).toMatchObject({ limit: report.limit, share: turn.share });
}, 30_000);

test("each category grows across a multi-turn session with tool results, and a turn with no successful request is shown as such", async () => {
  await Bun.write(`${box.work}/more.txt`, "more text\n".repeat(200));
  fake.script(
    { chunks: ["Reading."], ...read("toolu_r1", "notes.txt"), usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1200, output: 10 } },
    failure({ status: 400, errorType: "invalid_request_error", errorMessage: "rejected" }),
    { chunks: ["Reading more."], ...read("toolu_r2", "more.txt"), usage: { input: 1300, output: 20 } },
    { chunks: ["Read that too."], usage: { input: 2000, output: 10, cacheRead: 600 } },
  );
  const id = await session(SONNET, "read the notes\nrejected\nread more\n");

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);

  expect(report.turns.map((t: any) => [t.turn, t.request])).toEqual([
    [1, 2],
    [2, null],
    [3, 5],
  ]);
  expect(report.turns[1].reason).toContain("no successful request");
  const [first, , third] = report.turns;
  expect(sum(first.categories)).toBe(1200);
  expect(sum(third.categories)).toBe(2600);
  const latest = await (await core.api(`/api/sessions/${id}/context`, { headers: { Prefer: "return=minimal" } })).json();
  expect(latest).toMatchObject({ deferred: true, lastRequest: 5, largestParts: [], turns: [third] });
  const events = box.records()[0]!.map(e => e.type === "request" && e.index === 5 ? { ...e, hash: "bad" } : e);
  expect(contextReport(events, undefined, "latest").turns[0]).toEqual(first);
  expect(third.categories.tool_result).toBeGreaterThan(first.categories.tool_result);
  expect(third.categories.user_message).toBeGreaterThan(0);
  expect(third.categories.model_reply).toBeGreaterThan(0);
}, 30_000);

test("the largest parts of the session's last request are listed by size, the big tool result first, with turn, category and an excerpt", async () => {
  // Under 2,000 lines and under the cap, so the file is returned whole, not as an outline (milestone seven).
  await Bun.write(`${box.work}/big.txt`, "BIG FILE START\n" + "lorem ipsum dolor sit amet\n".repeat(1900));
  fake.script(
    { chunks: ["Reading."], ...read("toolu_r1", "notes.txt"), usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1200, output: 10 } },
    { chunks: ["Reading the big one."], ...read("toolu_r2", "big.txt"), usage: { input: 1300, output: 20 } },
    { chunks: ["Done."], usage: { input: 20000, output: 10 } },
    { chunks: ["One."], usage: { input: 20100, output: 5 } },
    { chunks: ["Two."], usage: { input: 20200, output: 5 } },
    { chunks: ["Three."], usage: { input: 20300, output: 5 } },
    { chunks: ["Four."], usage: { input: 20400, output: 5 } },
  );
  const id = await session([...SONNET, "--tool-output-cap", "100000"], "read the notes\nread big.txt\none\ntwo\nthree\nfour\n");

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);

  expect(report.lastRequest).toBe(8);
  expect(report.largestParts).toHaveLength(10);
  const [largest] = report.largestParts;
  expect(largest).toMatchObject({ turn: 2, category: "tool_result" });
  expect(largest.excerpt).toContain("BIG FILE START");
  expect(largest.excerpt).not.toContain("\n");
  expect(largest.excerpt.length).toBeLessThanOrEqual(121);
  const sizes = report.largestParts.map((p: any) => p.estimatedTokens);
  expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  // Each part carries the turn that added it.
  const notes = report.largestParts.find((p: any) => p.category === "tool_result" && p.excerpt.includes("first line"));
  expect(notes.turn).toBe(1);
  expect(report.largestParts.find((p: any) => p.category === "system_prompt").turn).toBe(1);
}, 30_000);

test("the largest parts carry the inspector's cache figures, a part the cache ended inside showing its estimated cached tokens", async () => {
  const long = "the long message ".repeat(6000).trim();
  fake.script(
    { chunks: ["One."], usage: { input: 100, output: 5, cacheWrite: 9900 } },
    { chunks: ["Two."], usage: { input: 5000, output: 5, cacheRead: 5000 } },
  );
  const id = await session(SONNET, `${long}\nbeta\n`);

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);
  const inspected = await core.json(`/api/sessions/${id}/requests/${report.lastRequest}`);

  const [largest] = report.largestParts;
  expect(largest).toMatchObject({ category: "user_message", cached: false, partlyCached: true });
  expect(largest.cachedTokens).toBeGreaterThan(0);
  for (const part of report.largestParts) {
    const same = inspected.parts[part.position];
    expect(part).toMatchObject({ estimatedTokens: same.estimatedTokens, cached: same.cached, partlyCached: same.partlyCached, cachedTokens: same.cachedTokens });
  }
}, 30_000);

test("with no context limit known the share is left out, and a turn whose response reported no usage is marked as counted locally", async () => {
  // The user's price table names the model without a context limit: the limit is unknown.
  mkdirSync(join(box.home, "prices"), { recursive: true });
  writeFileSync(
    join(box.home, "prices", "anthropic.json"),
    JSON.stringify({ models: { "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } } }),
  );
  fake.script({ chunks: ["Counted."], usage: { input: 900, output: 10 } }, { chunks: ["Not reported."], usage: null });
  const id = await session(SONNET, "one\ntwo\n");

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);

  expect(report.limit).toEqual({ tokens: null, source: null });
  expect(report.turns.map((t: any) => t.share)).toEqual([null, null]);
  expect(report.turns[0]).toMatchObject({ total: 900, basis: "reported", countedLocally: false });
  const local = report.turns[1];
  expect(local).toMatchObject({ basis: "counted_locally", countedLocally: true });
  expect(local.total).toBeGreaterThan(0);
  expect(sum(local.categories)).toBe(local.total);
}, 30_000);

test("the context limit the provider stated at session start wins over the price table", async () => {
  const copilot = startFakeCopilot();
  try {
    copilot.chat.script({ chunks: ["Hello."], usage: { input: 3200, output: 10, cacheRead: 0 } });
    await box.run(["login", "copilot"], "", copilot.env);
    const before = new Set(box.recordFiles());
    // gpt-4.1's listing gives a 64,000-token prompt limit; Copilot's price table gives none.
    expect((await box.run(["run", "--provider", "copilot", "--model", "gpt-4.1"], "hello\n", copilot.env)).code).toBe(0);
    const id = basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");

    core = await serve(box);
    const report = await core.json(`/api/sessions/${id}/context`);

    expect(report.limit).toEqual({ tokens: 64000, source: "session_start" });
    expect(report.turns[0]).toMatchObject({ total: 3200, share: 0.05 });
  } finally {
    await copilot.stop();
  }
}, 30_000);

test("Inspector and Context Usage separate the instructions and skills actually rendered by a custom prompt", async () => {
  const prompts = join(box.work, ".quartermaster", "prompts");
  mkdirSync(prompts, { recursive: true });
  writeFileSync(join(prompts, "SYSTEM.md"), "Role: [{{persona}}] / [{{persona}}]\nBase: {{instructions}} / {{instructions}}\n\n{{skills}}\nBranch: {{gitBranch}}\nUnknown: {{custom}}\n");
  writeFileSync(join(prompts, "PERSONA.md"), "Fixture role 🧰 {{instructions}}");
  writeFileSync(join(prompts, "SKILLS-HEADING.md"), "Unused heading for a custom system");
  writeFileSync(join(box.work, "CLAUDE.md"), "Project rules with {{skills}} left literal.");
  writeFileSync(join(box.home, "AGENTS.md"), "Personal rules.");
  writeFileSync(join(box.home, "APPEND_SYSTEM.md"), "Added: {{skills}}! Literal: {{persona}}");
  const skill = join(box.home, "skills", "diagnosing-bugs");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\nname: diagnosing-bugs\ndescription: Diagnose a fixture bug.\n---\nFixture skill body.\n");
  fake.script({ chunks: ["Done."], usage: { input: 3000, output: 5, cacheRead: 600 } });
  const id = await session(SONNET, "/diagnosing-bugs fixture\n");
  core = await serve(box);
  const inspected = await core.json(`/api/sessions/${id}/requests/1`);
  const report = await core.json(`/api/sessions/${id}/context`);
  expect(inspected.verified).toBe(true);
  for (const category of ["instruction_file", "skills_catalogue", "invoked_skill"]) expect(report.turns[0].categories[category]).toBeGreaterThan(0);
  const events = box.records()[0]!;
  const payload = fake.requests[0]!;
  const payloadSystem = payload.json.system[0].text;
  const rebuilt = rebuildRequest(events, 1);
  if (!rebuilt.ok) throw new Error(rebuilt.reason);
  expect(rebuilt.bytes).toEqual(payload.bytes);
  expect(inspected.hash).toBe(sha256(payload.bytes));
  const system = inspected.parts.find((p: any) => p.category === "system_prompt");
  expect(system.breakdown.map((part: any) => part.text).join("")).toBe(payloadSystem);
  expect(payloadSystem).not.toContain("Branch:");
  expect(payloadSystem).toContain("Unknown: {{custom}}");
  expect(payloadSystem).toContain("Role: [{{persona}}] / [{{persona}}]");
  expect(payloadSystem).toContain("Added:");
  expect(payloadSystem).toContain("Literal: {{persona}}");
  expect(payloadSystem).not.toContain("Fixture role");
  expect(payloadSystem).not.toContain("Unused heading for a custom system");
  const recorded = events.find(e => e.type === "session_start")!;
  expect(Object.hasOwn(recorded.prompts ?? {}, "SKILLS-HEADING.md")).toBe(false);
  expect(recorded.projectFiles).not.toContain(".quartermaster/prompts/SKILLS-HEADING.md");
  expect(system.breakdown.some((part: any) => part.category === "skills_heading")).toBe(false);
  expect(system.breakdown.filter((part: any) => part.category === "instruction_file").map((part: any) => part.source)).toEqual([
    join(box.home, "AGENTS.md"), join(box.work, "CLAUDE.md"), join(box.home, "AGENTS.md"), join(box.work, "CLAUDE.md"),
  ]);
  expect(system.breakdown.some((part: any) => part.category === "persona")).toBe(false);
  expect(system.breakdown.filter((part: any) => part.category === "skills_catalogue")).toHaveLength(2);
  const tally: Record<string, number> = {};
  for (const part of inspected.parts) {
    const sections = part.breakdown ?? [part];
    expect(sections.reduce((sum: number, section: any) => sum + section.estimatedTokens, 0)).toBe(part.estimatedTokens);
    expect(sections.reduce((sum: number, section: any) => sum + section.cachedTokens, 0)).toBe(part.cachedTokens);
    for (const section of sections) tally[section.category] = (tally[section.category] ?? 0) + section.estimatedTokens;
  }
  for (const [key, value] of Object.entries(tally)) expect(report.turns[0].categories[key]).toBe(value);

  // A historical record or a future metadata version is not re-attributed from files on disk.
  for (const promptProvenance of [undefined, { version: 999 }, { version: 1, system: [{ start: 0, end: 2 }] }]) {
    const historical = events.map(e => e.type === "session_start" ? { ...e, promptProvenance } : e);
    const other = inspectRequest(historical, 1);
    if (!other?.verified) throw new Error("attribution must not affect verification");
    expect(other.parts.find(p => p.category === "system_prompt")?.breakdown).toBeUndefined();
    expect(other.parts[system.position]?.estimatedTokens).toBe(system.estimatedTokens);
    expect(other.cache).toEqual(inspected.cache);
  }
  expect(sum(report.turns[0].categories)).toBe(3600);
}, 30_000);
