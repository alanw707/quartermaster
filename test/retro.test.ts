import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { textOf } from "../src/message-text.ts";
import { sha256 } from "../src/requests.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider, type Script } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * The retrospective (milestone five, ticket 10): a built-in extension that runs
 * one last turn from `RETRO.md`, on `/retro` and when a session of
 * `retro.minTurns` or more turns ends, and records the model's Improvement
 * Proposals. A session ending by Handoff drafts both in one request.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"];
const RETRO = readFileSync(join(import.meta.dir, "..", "prompts", "RETRO.md"), "utf8").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
const HANDOFF = "## Goal\nRename the widget.\n\n## Next steps\nSee memory use-bun-1a2b3c.";

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  // Recall stays out of these tests: only the retrospective's message of nearest memories is checked.
  writeConfig({ memory: { recall: false }, handoff: { autoContinue: false } });
  // One project memory near the session's topic, one the session is not about.
  writeMemory("use-bun-1a2b3c", { description: "Run the widget tests with bun", type: "project" }, "Use `bun test`, never `npm test`.");
  writeMemory("old-note-4d5e6f", { description: "Release notes go in CHANGES", type: "reference" }, "CHANGES.md at the root.");
  writeFileSync(join(box.work, "AGENTS.md"), "# Agents\n\nBe brief.\n");
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  box.cleanup();
});

const writeConfig = (config: unknown) => {
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify(config));
};
const memoryDir = () => join(box.work, ".quartermaster", "memory");

function writeMemory(id: string, fields: Record<string, string>, body: string): void {
  mkdirSync(memoryDir(), { recursive: true });
  const front = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n");
  writeFileSync(join(memoryDir(), `${id}.md`), `---\n${front}\n---\n\n${body}\n`);
}

const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];
const users = (events: SessionEvent[]) =>
  ofType(events, "user_message").map(({ message, seq: _s, time: _t, type: _y, ...rest }) => ({ text: textOf(message.content), ...rest }));
/** The text of request `index`'s last user message. */
const lastUserText = (index: number) => {
  const messages = fake.requests[index]!.json.messages as any[];
  const last = messages.findLast((m) => m.role === "user");
  return typeof last.content === "string" ? last.content : last.content.map((p: any) => p.text ?? "").join("");
};

/** The model's answer: the proposals as one fenced json block. */
const proposalsBlock = (proposals: unknown[]) => "```json\n" + JSON.stringify({ proposals }, null, 2) + "\n```";
const PROPOSALS = [
  { action: "add", layer: "project", type: "mistake", description: "Rename widgets with the rename script", body: "Run `scripts/rename.ts`; editing by hand misses the index.", tags: ["widget"] },
  { action: "update", id: "use-bun-1a2b3c", body: "Use `bun test --bail`, never `npm test`.", why: "the flag saves time" },
  { action: "supersede", id: "old-note-4d5e6f", type: "reference", description: "Release notes go in docs/CHANGES.md", body: "docs/CHANGES.md, not the root.", why: "the file moved" },
  { action: "remove", id: "use-bun-1a2b3c", why: "unused for 60 days" },
  { action: "edit", path: "AGENTS.md", text: "# Agents\n\nBe brief. Use the rename script.\n", why: "the rename mistake" },
];

/** `count` turns of the developer's, each answered "Done n." */
const turns = (count: number): Script[] => Array.from({ length: count }, (_, i) => ({ chunks: [`Done ${i + 1}.`] }));
const lines = (count: number) => Array.from({ length: count }, (_, i) => `rename the widget, step ${i + 1}\n`).join("");

test("/retro: a last turn from RETRO.md after a recorded message of the nearest memories; the fixed proposals are recorded, and nothing is applied", async () => {
  fake.script({ chunks: ["Renamed."] }, { chunks: [proposalsBlock(PROPOSALS)] });

  const result = await box.run(RUN, "rename the widget and run its tests with bun\n/retro\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(2);
  const events = box.records()[0]!;
  const sent = users(events);
  // The retrospective's two messages, both by the extension, delivered as the next turn: the nearest memories, then RETRO.md.
  expect(sent).toHaveLength(3);
  expect(sent[1]).toMatchObject({ by: "retro", delivery: "nextTurn" });
  expect(sent[1]!.text).toContain("deterministic script");
  expect(sent[1]!.text).toContain("Topic: rename the widget and run its tests with bun");
  expect(sent[1]!.text).toContain("- use-bun-1a2b3c (project, project): Run the widget tests with bun");
  expect(sent[2]).toEqual({ text: RETRO, by: "retro", delivery: "nextTurn", prompt: { name: "RETRO.md", source: "builtin", hash: sha256(RETRO) } });
  expect(lastUserText(1)).toBe(RETRO);

  // The built-in extension is listed, as every extension is.
  expect(ofType(events, "session_start")[0].extensions).toContainEqual(expect.objectContaining({ name: "retro", layer: "builtin" }));

  const proposals = ofType(events, "improvement_proposal");
  expect(proposals.map((p) => [p.id, p.kind, p.by])).toEqual([
    ["p1", "memory_add", "retro"],
    ["p2", "memory_update", "retro"],
    ["p3", "memory_supersede", "retro"],
    ["p4", "memory_remove", "retro"],
    ["p5", "file_edit", "retro"],
  ]);
  const [add, update, supersede, remove, edit] = proposals;
  expect(add.target).toBe(join(memoryDir(), `${add.memoryId}.md`));
  expect(add.memoryId).toMatch(/^rename-widgets-with-the-rename-script-[0-9a-f]{6}$/);
  expect(add.before).toBeUndefined();
  expect(add.after).toContain('type: "mistake"');
  expect(add.after).toContain(`source: ["${events[0]!.sessionId}"]`);
  expect(add.after).toEndWith("Run `scripts/rename.ts`; editing by hand misses the index.\n");
  expect(update).toMatchObject({ target: join(memoryDir(), "use-bun-1a2b3c.md"), memoryId: "use-bun-1a2b3c", why: "the flag saves time" });
  expect(update.before).toContain("never `npm test`.");
  expect(update.after).toContain('description: "Run the widget tests with bun"');
  expect(update.after).toEndWith("Use `bun test --bail`, never `npm test`.\n");
  expect(supersede.supersedes).toEqual({ id: "old-note-4d5e6f", path: join(memoryDir(), "old-note-4d5e6f.md") });
  expect(supersede.before).toContain("CHANGES.md at the root.");
  expect(supersede.after).toContain("docs/CHANGES.md, not the root.");
  expect(remove).toMatchObject({ target: join(memoryDir(), "use-bun-1a2b3c.md"), after: "", memoryId: "use-bun-1a2b3c" });
  expect(edit).toMatchObject({ target: join(box.work, "AGENTS.md"), before: "# Agents\n\nBe brief.\n", after: "# Agents\n\nBe brief. Use the rename script.\n" });

  // Nothing is applied until the developer decides.
  expect(ofType(events, "proposal_decision")).toEqual([]);
  expect(readFileSync(join(box.work, "AGENTS.md"), "utf8")).toBe("# Agents\n\nBe brief.\n");
  expect(existsSync(add.target)).toBe(false);
  expect(result.stderr).toContain("[retro] 5 Improvement Proposals recorded; review them in the app's Details, Proposals.");
});

test("a session of retro.minTurns turns runs the retrospective when it ends; a shorter one is skipped", async () => {
  fake.script(...turns(5), { chunks: [proposalsBlock(PROPOSALS.slice(0, 1))] });
  const long = await box.run(RUN, lines(5), env);
  expect(long.code).toBe(0);
  expect(fake.requests).toHaveLength(6);
  expect(lastUserText(5)).toBe(RETRO);
  const events = box.records()[0]!;
  expect(users(events).at(-2)!.text).toContain("Activity review");
  expect(ofType(events, "improvement_proposal")).toHaveLength(1);
  // The retrospective's turn comes before the end.
  expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "user_exit" });
  expect(events.findIndex((e) => e.type === "improvement_proposal")).toBeLessThan(events.length - 1);

  fake.script(...turns(4));
  const short = await box.run(RUN, lines(4), env);
  expect(short.code).toBe(0);
  // Four turns, and no fifth request: the retrospective was skipped.
  expect(fake.requests).toHaveLength(10);
  expect(JSON.stringify(fake.requests.slice(6).map((r) => r.json))).not.toContain("retrospective");
  const shorter = box.records().find((record) => ofType(record, "turn_usage").length === 4)!;
  expect(ofType(shorter, "improvement_proposal")).toEqual([]);
});

test("retro.auto off and retro.minTurns are settings", async () => {
  writeConfig({ memory: { recall: false }, retro: { auto: "off" } });
  fake.script(...turns(5));
  expect((await box.run(RUN, lines(5), env)).code).toBe(0);
  expect(fake.requests).toHaveLength(5);

  writeConfig({ memory: { recall: false }, retro: { minTurns: 1 } });
  fake.script(...turns(1), { chunks: [proposalsBlock([])] });
  expect((await box.run(RUN, lines(1), env)).code).toBe(0);
  expect(fake.requests).toHaveLength(7);
  expect(lastUserText(6)).toBe(RETRO);
});

test("a Handoff ending: one request holds HANDOFF.md then RETRO.md; the reply is split into the Handoff and the proposals", async () => {
  fake.script(...turns(5), { chunks: [HANDOFF + "\n\n" + proposalsBlock(PROPOSALS.slice(0, 2))] });

  // "q" answers the Handoff's [s]tart · [e]dit · [q]uit.
  const result = await box.run(RUN, lines(5) + "/handoff\nq\n", env);

  expect(result.code).toBe(0);
  // One drafting request, and no turn of its own for the retrospective.
  expect(fake.requests).toHaveLength(6);
  const drafting = lastUserText(5);
  expect(drafting.startsWith("This session is ending. Write a Handoff")).toBe(true);
  expect(drafting.endsWith(RETRO)).toBe(true);
  // The nearest memories came before the instruction, in the same request.
  const messages = fake.requests[5]!.json.messages as any[];
  expect(JSON.stringify(messages.at(-2))).toContain("Topic: rename the widget");
  expect(JSON.stringify(messages.at(-2))).toContain("deterministic script");

  const events = box.records()[0]!;
  const drafted = users(events).at(-1)!;
  expect(drafted).toMatchObject({
    writtenBy: "quartermaster",
    purpose: "handoff",
    added: [{ by: "retro", prompt: { name: "RETRO.md", source: "builtin", hash: sha256(RETRO) } }],
  });
  expect(users(events).at(-2)).toMatchObject({ by: "retro", delivery: "nextTurn" });
  // The Handoff is the reply without the block; the proposals are recorded before it.
  const handoff = ofType(events, "handoff")[0];
  expect(handoff.text).toBe(HANDOFF);
  expect(ofType(events, "improvement_proposal").map((p) => p.kind)).toEqual(["memory_add", "memory_update"]);
  expect(events.findIndex((e) => e.type === "improvement_proposal")).toBeLessThan(events.indexOf(handoff));
  expect(result.stdout).toContain(`--- Handoff ---\n${HANDOFF}\n---`);
  expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });
});

test("a short session's Handoff is drafted as before, with HANDOFF.md alone", async () => {
  fake.script(...turns(2), { chunks: [HANDOFF] });
  const result = await box.run(RUN, lines(2) + "/handoff\nq\n", env);
  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(3);
  expect(lastUserText(2)).not.toContain("retrospective");
  expect(users(box.records()[0]!).at(-1)!.added).toBeUndefined();
});

test("retro.autoApply accepts every proposal as it is recorded", async () => {
  writeConfig({ memory: { recall: false }, retro: { autoApply: true } });
  fake.script({ chunks: ["Renamed."] }, { chunks: [proposalsBlock([PROPOSALS[0], PROPOSALS[4]])] });

  expect((await box.run(RUN, "rename the widget\n/retro\n", env)).code).toBe(0);

  const events = box.records()[0]!;
  const [add] = ofType(events, "improvement_proposal");
  const decisions = ofType(events, "proposal_decision");
  expect(decisions.map((d) => [d.proposalId, d.decision, d.by])).toEqual([
    ["p1", "accepted", "autoApply"],
    ["p2", "accepted", "autoApply"],
  ]);
  expect(readFileSync(add.target, "utf8")).toBe(add.after);
  expect(readFileSync(join(box.work, "AGENTS.md"), "utf8")).toBe("# Agents\n\nBe brief. Use the rename script.\n");
});

test("a reply without a usable block records nothing and says so", async () => {
  fake.script({ chunks: ["Renamed."] }, { chunks: ["I have nothing to propose."] });
  const result = await box.run(RUN, "rename the widget\n/retro\n", env);
  expect(result.code).toBe(0);
  expect(ofType(box.records()[0]!, "improvement_proposal")).toEqual([]);
  expect(result.stderr).toContain("[retro] warning: the retrospective's reply held no proposals block; nothing was recorded.");
});

test("Memory Integrity keeps proposals pending and omits automatic retrospective memory lists", async () => {
  writeConfig({ memory: { recall: false, integrity: true }, retro: { autoApply: true } });
  fake.script({ chunks: ["Renamed."] }, { chunks: [proposalsBlock([PROPOSALS[0], PROPOSALS[4]])] });
  expect((await box.run(RUN, "rename the widget\n/retro\n", env)).code).toBe(0);
  const events = box.records()[0]!;
  expect(ofType(events, "improvement_proposal")).toHaveLength(2);
  expect(ofType(events, "proposal_decision")).toHaveLength(0);
  const request = JSON.stringify(fake.requests[1]!.json.messages);
  expect(request).not.toContain("use-bun-1a2b3c");
  expect(request).toContain("Activity review");
  expect(request).toContain("memory_search");
  expect(request).toContain("memory_get");
  expect(request).not.toContain("Save each mistake");
});

test("retro skips duplicate additions, unchanged lessons and attempts to revive retired memories", async () => {
  writeMemory("retired-111111", { description: "Old guidance", type: "project" }, "Retired.");
  const path = join(memoryDir(), "retired-111111.md");
  writeFileSync(path, readFileSync(path, "utf8").replace("---\n", "---\nretired: true\n"));
  const proposals = [PROPOSALS[0], PROPOSALS[0],
    { action: "update", id: "use-bun-1a2b3c", body: "Use `bun test`, never `npm test`." },
    { action: "update", id: "retired-111111", body: "Bring this back" },
    { ...PROPOSALS[1], expires: "2099-01-01" },
  ];
  fake.script({ chunks: ["Done."] }, { chunks: [proposalsBlock(proposals)] });
  expect((await box.run(RUN, "rename the widget\n/retro\n", env)).code).toBe(0);
  const drafts = ofType(box.records()[0]!, "improvement_proposal");
  expect(drafts.map(d => d.kind)).toEqual(["memory_add", "memory_update"]);
  expect(drafts[1].after).toContain("2099-01-01");
});
