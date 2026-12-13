import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { loginToFakeCodex, startFakeCodex } from "./fake-codex.ts";
import { startFakeCopilot } from "./fake-copilot.ts";
import { startFakeProvider, type ReceivedRequest, type Script } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";
import { rebuildRequest, requestEvents } from "../src/requests.ts";
import { prefixChange } from "../src/warnings.ts";
import { exchange } from "../src/exchange.ts";

/**
 * Continuing an ended session over `qm run --continue` (milestone four,
 * ticket 06): the record is reopened and appended to, `session_resumed`
 * marks the break, the next request carries the same prefix as the last one
 * before the end (so the provider's cache still applies), and every request
 * on both sides of the break rebuilds and verifies from the record.
 */

let box: Sandbox | undefined;
let stopFake: (() => Promise<void>) | undefined;

afterEach(async () => {
  await stopFake?.();
  stopFake = undefined;
  box?.cleanup();
  box = undefined;
});

/** One wire format, as a fake serves it: how to log in, the `qm run` arguments, and the requests it received. */
type Wire = {
  name: string;
  wire: string;
  run: string[];
  env: Record<string, string>;
  script(...scripts: Script[]): void;
  requests: ReceivedRequest[];
};

const ANTHROPIC_KEY = "sk-ant-test-0000-not-a-real-key";

const WIRES: Record<string, (box: Sandbox) => Promise<Wire>> = {
  async anthropic(box) {
    const fake = startFakeProvider();
    stopFake = fake.stop;
    await box.run(["login", "anthropic"], ANTHROPIC_KEY + "\n");
    const env = { QM_ANTHROPIC_BASE_URL: fake.url };
    return { name: "anthropic", wire: "anthropic-messages", run: ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], env, script: fake.script, requests: fake.requests };
  },
  async "copilot chat completions"(box) {
    const fake = startFakeCopilot();
    stopFake = fake.stop;
    await box.run(["login", "copilot"], "", fake.env);
    return { name: "copilot", wire: "openai-completions", run: ["run", "--provider", "copilot", "--model", "gpt-4.1"], env: fake.env, script: fake.chat.script, requests: fake.chat.requests };
  },
  async "codex responses"(box) {
    const fake = startFakeCodex();
    stopFake = fake.stop;
    await loginToFakeCodex(box, fake);
    return { name: "codex", wire: "openai-responses", run: ["run", "--provider", "codex", "--model", "gpt-5.4"], env: fake.env, script: fake.chat.script, requests: fake.chat.requests };
  },
};

const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];
const idOf = (events: SessionEvent[]) => String(events[0]!.sessionId);

/** Every request in a record rebuilds from it and matches the hash of the bytes sent. */
function expectAllVerify(events: SessionEvent[]) {
  const requests = requestEvents(events);
  expect(requests.map((r) => r.index)).toEqual(requests.map((_, i) => i + 1));
  for (const request of requests) {
    const rebuilt = rebuildRequest(events, Number(request.index));
    expect(rebuilt).toMatchObject({ ok: true });
  }
}

/**
 * A request's bytes as text, with the session's own id taken out (Codex sends
 * it as `prompt_cache_key`), and the ids the fake gave its replies, which it
 * numbers by the requests it has had (the responses wire sends them back).
 */
const withoutId = (request: ReceivedRequest, id: string) =>
  new TextDecoder().decode(request.bytes).replaceAll(id, "<session>").replace(/_fake_\d+/g, "_fake_N");

/** The first turn reads a file (so the conversation holds a tool call and its result), the second replies. */
const FIRST_TURN: Script[] = [
  { chunks: ["Reading."], toolUse: { id: "call_1", name: "read", input: { path: "notes.txt" } }, usage: { input: 1000, output: 20, cacheWrite: 1000 } },
  { chunks: ["It says hello."], usage: { input: 100, output: 10, cacheRead: 1000 } },
];
const SECOND_TURN: Script[] = [{ chunks: ["Done."], usage: { input: 50, output: 5, cacheRead: 1100 } }];

for (const [name, setUp] of Object.entries(WIRES)) {
  test(`${name}: end, then qm run --continue; the continued request has the prefix of the last one before the end, byte for byte, and every request verifies`, async () => {
    box = sandbox();
    await Bun.write(`${box.work}/notes.txt`, "hello\n");
    const wire = await setUp(box);

    // A session of one turn, ended by input ending (user_exit).
    wire.script(...FIRST_TURN);
    const first = await box.run(wire.run, "read the notes\n", wire.env);
    expect(first.code).toBe(0);
    const id = idOf(box.records()[0]!);
    const before = readFileSync(box.recordFiles()[0]!, "utf8");
    expect(ofType(box.records()[0]!, "session_end")).toMatchObject([{ reason: "user_exit" }]);

    // Continued: the provider connection is made fresh, on the recorded provider and model.
    wire.script(...SECOND_TURN);
    const continued = await box.run(["run", "--continue", id], "and now?\n", wire.env);
    expect(continued.code).toBe(0);
    expect(continued.stderr).toContain(`Session ${id} (${wire.name}, `);
    expect(continued.stdout).toContain("Done.");
    // No new record: the same one, appended to, never rewritten.
    expect(box.recordFiles()).toHaveLength(1);
    const after = readFileSync(box.recordFiles()[0]!, "utf8");
    expect(after.startsWith(before)).toBe(true);

    const events = box.records()[0]!;
    const types = events.map((e) => e.type);
    const resumed = types.indexOf("session_resumed");
    // The extensions loaded for the continuation are recorded with it (here only the built-ins: the retrospective, ticket 10, and the task list, ticket 07).
    expect((events[resumed] as any).extensions.map((e: any) => e.name)).toEqual(["retro", "tasks"]);
    expect(resumed).toBeGreaterThan(0);
    // `session_resumed` follows the last `session_end`, and the continued session ends again.
    expect(types[resumed - 1]).toBe("session_end");
    expect(types.at(-1)).toBe("session_end");
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i));
    expect(Object.keys(events[resumed]!).sort()).toEqual(["checks", "extensions", "seq", "time", "type"]);
    expect(events[resumed]!.checks).toMatchObject({ list: [], knownFailures: [] });

    // Every request on both sides of the break rebuilds and verifies.
    expectAllVerify(events);
    const requests = requestEvents(events);
    expect(requests).toHaveLength(3);
    expect(requests[2]!.seq).toBeGreaterThan(events[resumed]!.seq);
    // The record's rebuilt bytes are the bytes the provider received.
    for (const [i, request] of wire.requests.entries()) {
      const rebuilt = rebuildRequest(events, i + 1);
      expect(rebuilt.ok && new TextDecoder().decode(rebuilt.bytes)).toBe(new TextDecoder().decode(request.bytes));
    }

    // The continued request repeats all of the last request before the end: nothing in the cacheable prefix changed.
    const lastBefore = wire.requests[1]!;
    const firstAfter = wire.requests[2]!;
    expect(prefixChange(lastBefore.json, firstAfter.json)).toBeNull();

    // Byte check: the same conversation run without a break sends the very same bytes.
    wire.script(...FIRST_TURN, ...SECOND_TURN);
    const control = await box.run(wire.run, "read the notes\nand now?\n", wire.env);
    expect(control.code).toBe(0);
    const controlId = idOf(box.records().find((r) => idOf(r) !== id)!);
    expect(wire.requests).toHaveLength(6);
    for (const i of [0, 1, 2]) expect(withoutId(wire.requests[i]!, id)).toBe(withoutId(wire.requests[i + 3]!, controlId));

    // Turns are numbered on across the break, and the cost sums both sides.
    expect(ofType(events, "turn_usage").map((u) => u.turn)).toEqual([1, 2]);
    const cost = await box.run(["cost", id]);
    expect(cost.code).toBe(0);
    expect(cost.stdout).toMatch(/^\s*1\s/m);
    expect(cost.stdout).toMatch(/^\s*2\s/m);
    const sum = (field: "input" | "output") => ofType(events, "turn_usage").reduce((total, u) => total + u.tokens[field], 0);
    expect(sum("input")).toBeGreaterThan(ofType(events, "turn_usage")[0].tokens.input);
    expect(cost.stdout).toMatch(new RegExp(`^total\\s+${sum("input").toLocaleString("en-US")}\\s+${sum("output").toLocaleString("en-US")}\\s`, "m"));

    // The Exchange marks the break.
    const kinds = exchange(events).map((item) => item.kind);
    const marker = kinds.indexOf("continued");
    expect(kinds[marker - 1]).toBe("session_end");
    expect(kinds.slice(marker + 1)).toContain("reply");
  }, 60_000);
}

test("a session continued twice keeps one record, numbers its requests on, and lists as continued", async () => {
  box = sandbox();
  const wire = await WIRES.anthropic!(box);
  wire.script({ chunks: ["One."] });
  expect((await box.run(wire.run, "one\n", wire.env)).code).toBe(0);
  const id = idOf(box.records()[0]!);
  wire.script({ chunks: ["Two."] });
  expect((await box.run(["run", "--continue", id], "two\n", wire.env)).code).toBe(0);
  wire.script({ chunks: ["Three."] });
  expect((await box.run(["run", "--continue", id.slice(0, 20)], "three\n", wire.env)).code).toBe(0);

  const events = box.records()[0]!;
  expect(ofType(events, "session_resumed")).toHaveLength(2);
  expect(ofType(events, "turn_usage").map((u) => u.turn)).toEqual([1, 2, 3]);
  expectAllVerify(events);
  // The third request carries all three messages of the developer.
  expect(wire.requests[2]!.json.messages).toHaveLength(5);

  // Listed as one session of three turns, ended.
  const list = await box.run(["sessions"]);
  const line = list.stdout.split("\n").find((l) => l.includes(id));
  expect(line).toMatch(/\s3\s.*\sended\s/);
});

test("a session ended by a Handoff refuses, naming its Handoff; the record is untouched", async () => {
  box = sandbox();
  const wire = await WIRES.anthropic!(box);
  wire.script({ chunks: ["Found it."] }, { chunks: ["## Goal\nRename the widget."] });
  expect((await box.run(wire.run, "find the widget\n/handoff\nq\n", wire.env)).code).toBe(0);
  const id = idOf(box.records()[0]!);
  const before = readFileSync(box.recordFiles()[0]!, "utf8");

  const refused = await box.run(["run", "--continue", id], "carry on\n", wire.env);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain(`qm: session ${id} ended in a Handoff; start a new session from it with qm run --from ${id}`);
  expect(readFileSync(box.recordFiles()[0]!, "utf8")).toBe(before);
  expect(wire.requests).toHaveLength(2);

  // Once its Handoff has started a session, the refusal names that session.
  wire.script({ chunks: ["Renaming."] });
  expect((await box.run(["run", "--from", id], "s\n\n\n\n\n", wire.env)).code).toBe(0);
  const next = idOf(box.records().find((r) => idOf(r) !== id)!);
  const again = await box.run(["run", "--continue", id], "", wire.env);
  expect(again.code).toBe(1);
  expect(again.stderr).toContain(`qm: session ${id} ended in a Handoff, which started session ${next}; continue that session instead`);
});

test("an unknown session, a running one, and settings given with --continue are refused clearly", async () => {
  box = sandbox();
  const wire = await WIRES.anthropic!(box);

  const unknown = await box.run(["run", "--continue", "20990101-000000-nosuch"], "", wire.env);
  expect(unknown.code).toBe(1);
  expect(unknown.stderr).toContain(`qm: no session "20990101-000000-nosuch"`);

  // A session still running in another qm has no session_end.
  wire.script({ chunks: ["One."] });
  const running = box.spawn(wire.run, wire.env);
  running.stdin.write("one\n");
  running.stdin.flush();
  for (const end = Date.now() + 15_000; ofType(box.records()[0] ?? [], "turn_usage").length === 0; await Bun.sleep(20)) {
    if (Date.now() > end) throw new Error("the first session never finished its turn");
  }
  const id = idOf(box.records()[0]!);
  const refused = await box.run(["run", "--continue", id], "", wire.env);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain(`qm: session ${id} has not ended: it is running, here or in another qm (process `);
  running.stdin.end();
  expect(await running.exited).toBe(0);

  const withModel = await box.run(["run", "--continue", id, "--model", "claude-haiku-4-5"], "", wire.env);
  expect(withModel.code).toBe(1);
  expect(withModel.stderr).toContain("qm: --continue runs on with the session's recorded provider, model, permission level and tool output cap; give it alone");
  expect(ofType(box.records()[0]!, "session_resumed")).toHaveLength(0);
});

test("two continues at once, in two processes: only one wins, the other finds the session running", async () => {
  const here = (box = sandbox());
  const wire = await WIRES.anthropic!(box);
  wire.script({ chunks: ["One."] });
  expect((await box.run(wire.run, "one\n", wire.env)).code).toBe(0);
  const id = idOf(box.records()[0]!);

  // Both keep their input open, so the winner is still running when the
  // other checks, however far apart the two processes start (CI starts them
  // seconds apart; with input already ended the winner could end the session
  // again first, and the second continue would rightly win too).
  wire.script({ chunks: ["Two."] });
  const both = [0, 1].map(() => {
    const child = here.spawn(["run", "--continue", id], wire.env);
    child.stdin.write("two\n");
    child.stdin.flush();
    return child;
  });
  const first = await Promise.race(both.map((child, i) => child.exited.then((code) => ({ i, code }))));
  expect(first.code).toBe(1);
  const loser = both[first.i]!;
  const winner = both[1 - first.i]!;
  expect(await new Response(loser.stderr).text()).toContain(`qm: session ${id} has not ended`);
  winner.stdin.end();
  expect(await winner.exited).toBe(0);

  const events = box.records()[0]!;
  expect(ofType(events, "session_resumed")).toHaveLength(1);
  expect(ofType(events, "user_message")).toHaveLength(2);
  expectAllVerify(events);
  expect(basename(box.recordFiles()[0]!)).toBe(`${id}.jsonl`);
}, 60_000);
