import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../src/gateway.ts";
import { readEvents } from "../src/record.ts";
import { LiveSessions, startOptions, type AutoContinue, type StreamEvent } from "../src/serve/live-sessions.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * The seam ticket 06 plugs auto-continue into on the serve side (ticket 07):
 * `LiveSessions`' `autoContinue`, asked after an automatic Handoff. Run in
 * this process, since `qm serve` does not take the hook from outside.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const HANDOFF = "## Goal\nRename the widget.";

let fake: FakeProvider;
let box: Sandbox;
let sessions: LiveSessions | undefined;
const saved = { home: process.env.QM_HOME, url: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ handoff: { contextShare: 0.5 } }));
  process.env.QM_HOME = box.home;
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
});

afterEach(async () => {
  await sessions?.endAll("app_closed");
  sessions = undefined;
  for (const [name, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.url]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await fake.stop();
  box.cleanup();
});

/** A live session past the trigger's share after its first turn, and every event its stream hears. */
async function triggered(autoContinue?: AutoContinue) {
  fake.script({ chunks: ["Big turn."], usage: { input: 110_000, output: 1000 } }, { chunks: [HANDOFF] }, { chunks: ["Carrying on."] });
  sessions = new LiveSessions(autoContinue ? { autoContinue } : {});
  const live = sessions.start(await startOptions(await connect("anthropic", "claude-sonnet-4-5"), box.work, "ask"));
  const events: StreamEvent[] = [];
  live.subscribe((event) => events.push(event));
  live.send("find the widget");
  for (const deadline = Date.now() + 10_000; !events.some((e) => e.type === "session_ended"); await Bun.sleep(10)) {
    if (Date.now() > deadline) throw new Error(`no session_ended; got ${JSON.stringify(events.map((e) => e.type))}`);
  }
  return { live, events };
}

test("with an autoContinue hook, an automatic Handoff starts the new session at once, told to the stream before the end", async () => {
  const asked: unknown[] = [];
  const { live, events } = await triggered((handoff, trigger) => {
    asked.push({ text: handoff.text, threshold: trigger.threshold });
    return {};
  });

  expect(asked).toEqual([{ text: HANDOFF, threshold: 0.5 }]);
  const types = events.map((e) => e.type);
  expect(types.slice(types.indexOf("handoff_ready"))).toEqual(["handoff_ready", "handoff_started", "session_ended"]);
  const started = events.find((e) => e.type === "handoff_started") as { startedSessionId: string };
  const next = sessions!.get(started.startedSessionId)!;
  expect(next).toBeDefined();
  expect(next).toMatchObject({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(readEvents(next.record)[1]).toMatchObject({ type: "started_from", sessionId: live.id, text: HANDOFF });
});

test("with no hook, qm serve's own: handoff.autoContinue starts the new session, carrying the count in started_from", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ handoff: { contextShare: 0.5, autoContinue: true } }));
  const { live, events } = await triggered();
  const started = events.find((e) => e.type === "handoff_started") as { startedSessionId: string } | undefined;
  expect(started).toBeDefined();
  const next = sessions!.get(started!.startedSessionId)!;
  expect(readEvents(next.record)[1]).toMatchObject({ type: "started_from", sessionId: live.id, text: HANDOFF, autoContinueCount: 1 });
});

test("with no hook and handoff.autoContinue off, an automatic Handoff waits for the developer", async () => {
  // Off explicitly: it is on by default since milestone five (ticket 10).
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ handoff: { contextShare: 0.5, autoContinue: false } }));
  const { events } = await triggered();
  expect(events.some((e) => e.type === "handoff_started" || e.type === "auto_continue_stopped")).toBe(false);
  expect(box.recordFiles()).toHaveLength(1);
});

test("at handoff.autoContinueLimit, the Handoff waits and the stream says why, in qm run's words", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ handoff: { contextShare: 0.5, autoContinue: true, autoContinueLimit: 1 } }));
  // Session one's big turn and Handoff; session two's first turn (the Handoff) is big too, and drafts again.
  fake.script(
    { chunks: ["Big turn."], usage: { input: 110_000, output: 1000 } },
    { chunks: [HANDOFF] },
    { chunks: ["Carrying on."], usage: { input: 110_000, output: 1000 } },
    { chunks: [HANDOFF] },
  );
  sessions = new LiveSessions();
  const first = sessions.start(await startOptions(await connect("anthropic", "claude-sonnet-4-5"), box.work, "ask"));
  const events: StreamEvent[] = [];
  first.subscribe((event) => {
    events.push(event);
    // Follow the auto-continued session as the page does.
    if (event.type === "handoff_started") sessions!.get(event.startedSessionId)?.subscribe((e) => events.push(e));
  });
  first.send("find the widget");
  for (const deadline = Date.now() + 15_000; events.filter((e) => e.type === "session_ended").length < 2; await Bun.sleep(10)) {
    if (Date.now() > deadline) throw new Error(`no second session_ended; got ${JSON.stringify(events.map((e) => e.type))}`);
  }
  const stopped = events.find((e) => e.type === "auto_continue_stopped");
  expect(stopped).toMatchObject({
    limit: 1,
    text: "auto-continue stopped after 1 automatic Handoff in a row, the limit set by handoff.autoContinueLimit; the Handoff waits for you.",
  });
  expect(events.filter((e) => e.type === "handoff_started")).toHaveLength(1);
  expect(box.recordFiles()).toHaveLength(2);
});

test("when the hook says to wait, an automatic Handoff waits for the developer", async () => {
  const { events } = await triggered(() => undefined);
  expect(events.some((e) => e.type === "handoff_started")).toBe(false);
  expect(sessions!.list()).toEqual([]);
  expect(box.recordFiles()).toHaveLength(1);
});
