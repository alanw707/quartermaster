import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";
import { HandoffAlreadyStarted, readHandoff, startFromHandoff } from "../src/handoff.ts";

/**
 * Edit the Handoff, choose the model, start later (ticket 04): `[e]dit` runs
 * `$EDITOR` on the text, start asks for provider, model, folder and permission
 * level (each defaulting to the old session's), `qm run --from <id>` starts a
 * Handoff left unstarted, and a Handoff starts at most one session.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "allow-edits"];
const HANDOFF = "## Goal\nRename the widget.\n\n## Next steps\nRename it.";
const EDITED = "## Goal\nRename the widget to gadget.\n\n## Next steps\nRename it, then run the tests.";
/** Answers to the four start questions that keep every default. */
const DEFAULTS = "\n\n\n\n";

const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];
const textIn = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((part: any) => part.text ?? "").join("") : "";
const isStarted = (events: SessionEvent[]) => events.some((e) => e.type === "started_from");
const idOf = (events: SessionEvent[]) => String(events[0]!.sessionId);

let box: Sandbox;
let anthropic: FakeProvider;
let copilot: FakeCopilot | undefined;

afterEach(async () => {
  await anthropic.stop();
  await copilot?.stop();
  copilot = undefined;
  box.cleanup();
});

async function setUp() {
  box = sandbox();
  anthropic = startFakeProvider();
  await box.run(["login", "anthropic"], KEY + "\n");
}

const env = () => ({ QM_ANTHROPIC_BASE_URL: anthropic.url, ...(copilot?.env ?? {}) });

/** A first session that drafts a Handoff and quits, leaving it unstarted. */
async function unstartedHandoff(): Promise<string> {
  anthropic.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] });
  const result = await box.run(RUN, "find the widget\n/handoff\nq\n", env());
  expect(result.code).toBe(0);
  return idOf(box.records()[0]!);
}

test("edit runs $EDITOR on the Handoff, shows the edited text, and the new session starts from it; both texts are kept", async () => {
  await setUp();
  const log = join(box.home, "editor.log");
  const editor = { EDITOR: `"${process.execPath}" "${join(import.meta.dir, "fake-editor.ts")}"`, QM_TEST_EDITOR_LOG: log, QM_TEST_EDITED_TEXT: EDITED + "\n" };
  anthropic.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] }, { chunks: ["Renaming to gadget."] });

  const result = await box.run(RUN, `find the widget\n/handoff\ne\ns\n${DEFAULTS}`, { ...env(), ...editor });

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("[s]tart · [e]dit · [q]uit");
  // The editor saw the drafted text, and the edited text is shown before starting.
  const edits = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(edits).toHaveLength(1);
  expect(edits[0].before.trim()).toBe(HANDOFF);
  expect(result.stdout).toContain(`--- Handoff ---\n${EDITED}\n---`);
  // The temporary file is gone.
  expect(existsSync(edits[0].path)).toBe(false);

  const records = box.records();
  const old = records.find((r) => !isStarted(r))!;
  const next = records.find(isStarted)!;
  // The drafted text stays in the old record; the final text is in started_from and is the first message.
  expect(ofType(old, "handoff")[0].text).toBe(HANDOFF);
  expect(next[1]).toMatchObject({ type: "started_from", sessionId: idOf(old), text: EDITED });
  const first = anthropic.requests[2]!.json;
  expect(first.messages).toHaveLength(1);
  expect(textIn(first.messages[0].content)).toBe(EDITED);
});

/** A child's output as it comes, and a way to wait for some text in it. */
function watch(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const seen = { text: "", done: false };
  const finished = (async () => {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) seen.text += decoder.decode(chunk.value, { stream: true });
    seen.done = true;
  })();
  const until = async (fits: () => boolean, what: string, ms = 15_000) => {
    for (const end = Date.now() + ms; !fits(); await Bun.sleep(20)) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}:\n${seen.text}`);
    }
  };
  return { seen, finished, until };
}

test("a terminal editor gets the keys typed while it runs: qm holds no read on stdin while $EDITOR runs", async () => {
  await setUp();
  const started = join(box.home, "editor-started");
  const editor = { EDITOR: `"${process.execPath}" "${join(import.meta.dir, "fake-terminal-editor.ts")}"`, QM_TEST_EDITOR_STARTED: started };
  anthropic.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] });

  const child = box.spawn(RUN, { ...env(), ...editor });
  const out = watch(child.stdout);
  const err = watch(child.stderr);
  child.stdin.write("find the widget\n/handoff\ne\n");
  child.stdin.flush();
  await out.until(() => existsSync(started), "the editor to start");
  // Typed while the editor runs: it is the editor's, not qm's.
  child.stdin.write("Typed in the editor.\n");
  child.stdin.flush();
  await out.until(() => out.seen.text.includes("Typed in the editor.\n---"), "the edited Handoff to be shown").catch((error) => {
    throw new Error(`${(error as Error).message}\nstderr:\n${err.seen.text}`);
  });
  child.stdin.write("q\n");
  child.stdin.end();

  expect(await child.exited).toBe(0);
  await Promise.all([out.finished, err.finished]);
  expect(err.seen.text).not.toContain("the editor");
  expect(out.seen.text).toContain(`--- Handoff ---\n${HANDOFF}\n\nTyped in the editor.\n---`);
}, 30_000);

test("start on another model of the same provider, with the models and their context limits listed", async () => {
  await setUp();
  anthropic.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] }, { chunks: ["On Haiku now."] });

  const result = await box.run(RUN, "find the widget\n/handoff\ns\n\nclaude-haiku-4-5\n\n\n", env());

  expect(result.code).toBe(0);
  // The choices show their defaults, and the model list comes with context limits.
  expect(result.stdout).toMatch(/Provider .*\[anthropic\]: /);
  expect(result.stdout).toContain("Model [claude-sonnet-4-5]");
  expect(result.stdout).toMatch(/claude-haiku-4-5\s+200,000/);
  const next = box.records().find(isStarted)!;
  expect(next[0]).toMatchObject({ provider: "anthropic", model: "claude-haiku-4-5", permissionLevel: "allow-edits" });
  expect(anthropic.requests[2]!.json.model).toBe("claude-haiku-4-5");
  expect(result.stdout).toContain("On Haiku now.");
});

test("start on another provider, in another folder and at another permission level", async () => {
  await setUp();
  copilot = startFakeCopilot();
  await box.run(["login", "copilot"], "", copilot.env);
  const folder = join(box.work, "sub");
  mkdirSync(folder);
  anthropic.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] });
  copilot.chat.script({ chunks: ["On Copilot now."] });

  // An unknown model is asked again rather than started.
  const result = await box.run(RUN, `find the widget\n/handoff\ns\ncopilot\nno-such-model\ngpt-4.1\nsub\nask\n`, env());

  expect(result.code).toBe(0);
  // Copilot's limit is the prompt limit it lists, not the window (ADR-0004).
  expect(result.stdout).toMatch(/gpt-4\.1\s+64,000/);
  expect(result.stderr).toContain('"no-such-model"');
  const next = box.records().find(isStarted)!;
  expect(next[0]).toMatchObject({ provider: "copilot", model: "gpt-4.1", cwd: folder, permissionLevel: "ask" });
  expect(textIn(copilot.chat.requests[0]!.json.messages.at(-1).content)).toBe(HANDOFF);
  expect(result.stdout).toContain("On Copilot now.");
  expect(result.stderr).toContain(`in ${folder}`);
});

test("qm run --from starts a Handoff left unstarted, with the same choices", async () => {
  await setUp();
  const oldId = await unstartedHandoff();
  anthropic.script({ chunks: ["Picking it up."] }, { chunks: ["Done."] });

  const result = await box.run(["run", "--from", oldId], `s\n${DEFAULTS}anything else?\n`, env());

  expect(result.code).toBe(0);
  expect(result.stdout).toContain(`--- Handoff ---\n${HANDOFF}\n---`);
  expect(result.stdout).toContain("[s]tart · [e]dit · [q]uit");
  expect(result.stdout).toContain("Picking it up.");
  expect(result.stdout).toContain("Done.");
  const next = box.records().find(isStarted)!;
  expect(next[0]).toMatchObject({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" });
  expect(next[1]).toMatchObject({ type: "started_from", sessionId: oldId, text: HANDOFF });
  expect(next.at(-1)).toMatchObject({ type: "session_end", reason: "user_exit" });
});

test("a second start from the same Handoff is refused, naming the session already started from it", async () => {
  await setUp();
  const oldId = await unstartedHandoff();
  anthropic.script({ chunks: ["Picking it up."] });
  expect((await box.run(["run", "--from", oldId], `s\n${DEFAULTS}`, env())).code).toBe(0);
  const newId = idOf(box.records().find(isStarted)!);

  const again = await box.run(["run", "--from", oldId], `s\n${DEFAULTS}`, env());

  expect(again.code).toBe(1);
  expect(again.stderr).toContain(newId);
  expect(again.stdout).not.toContain("[s]tart");
  expect(box.records()).toHaveLength(2);

  // The core refuses too, with a typed error, for the serve API.
  const saved = process.env.QM_HOME;
  process.env.QM_HOME = box.home;
  try {
    const handoff = readHandoff(oldId)!;
    const refused = await startFromHandoff(handoff, { onEvent: () => {} }).catch((error) => error);
    expect(refused).toBeInstanceOf(HandoffAlreadyStarted);
    expect(refused).toMatchObject({ sessionId: oldId, startedSessionId: newId });
  } finally {
    if (saved === undefined) delete process.env.QM_HOME;
    else process.env.QM_HOME = saved;
  }
  expect(box.records()).toHaveLength(2);
});

test("two qm run --from started at once on the same Handoff start one session between them", async () => {
  await setUp();
  const oldId = await unstartedHandoff();
  // A reply for each, so a second start, if it happened, would run and be recorded.
  anthropic.script({ chunks: ["Picking it up."] }, { chunks: ["Picking it up too."] });

  const results = await Promise.all([
    box.run(["run", "--from", oldId], `s\n${DEFAULTS}`, env()),
    box.run(["run", "--from", oldId], `s\n${DEFAULTS}`, env()),
  ]);

  const started = box.records().filter(isStarted);
  expect(started).toHaveLength(1);
  expect(results.map((r) => r.code).sort()).toEqual([0, 1]);
  const refused = results.find((r) => r.code === 1)!;
  expect(refused.stderr).toContain(idOf(started[0]!));
  // No claim is left behind.
  expect(readdirSync(join(box.home, "sessions")).filter((name) => !name.endsWith(".jsonl"))).toEqual([]);
}, 30_000);

test("qm run --from on a session with no Handoff is refused with a clear message", async () => {
  await setUp();
  anthropic.script({ chunks: ["Found it."] });
  await box.run(RUN, "find the widget\n", env());
  const id = idOf(box.records()[0]!);

  const result = await box.run(["run", "--from", id], "s\n", env());

  expect(result.code).toBe(1);
  expect(result.stderr).toContain(`session ${id} has no Handoff`);
  expect(box.records()).toHaveLength(1);

  const missing = await box.run(["run", "--from", "nonesuch"], "", env());
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain("nonesuch");
});
