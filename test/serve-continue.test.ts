import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeCopilot } from "./fake-copilot.ts";
import { startFakeProvider, type ReceivedRequest, type Script } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";
import { rebuildRequest, requestEvents } from "../src/requests.ts";
import { prefixChange } from "../src/warnings.ts";

/**
 * Continuing an ended session over `qm serve` (milestone four, ticket 06):
 * `POST /api/sessions/:id/continue` answers as `POST /api/sessions` does, and
 * the continued session streams and takes messages as any live session. The
 * record is the same one, appended to; every request on both sides of the
 * break verifies; the refusals say why.
 */

let box: Sandbox | undefined;
let core: Served | undefined;
let stopFake: (() => Promise<void>) | undefined;

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await stopFake?.();
  stopFake = undefined;
  box?.cleanup();
  box = undefined;
});

type Wire = { provider: string; model: string; env: Record<string, string>; script(...scripts: Script[]): void; requests: ReceivedRequest[] };

const WIRES: Record<string, (box: Sandbox) => Promise<Wire>> = {
  async "anthropic messages"(box) {
    const fake = startFakeProvider();
    stopFake = fake.stop;
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    return { provider: "anthropic", model: "claude-sonnet-4-5", env: { QM_ANTHROPIC_BASE_URL: fake.url }, script: fake.script, requests: fake.requests };
  },
  async "copilot chat completions"(box) {
    const fake = startFakeCopilot();
    stopFake = fake.stop;
    await box.run(["login", "copilot"], "", fake.env);
    return { provider: "copilot", model: "gpt-4.1", env: fake.env, script: fake.chat.script, requests: fake.chat.requests };
  },
};

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Open a session's event stream; `until` waits for an event that fits. */
async function stream(id: string) {
  const response = await core!.api(`/api/sessions/${id}/events`);
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: any[] = [];
  let buffered = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffered += decoder.decode(value, { stream: true });
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        events.push(JSON.parse(buffered.slice(0, i)));
        buffered = buffered.slice(i + 1);
      }
    }
  })();
  return {
    events,
    async until(fits: (event: any) => boolean, ms = 15_000): Promise<any> {
      for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(10)) {
        const found = events.find(fits);
        if (found) return found;
      }
      throw new Error(`no such event; got ${JSON.stringify(events)}`);
    },
  };
}

const turnEnded = (turn: number) => (e: any) => e.type === "turn_ended" && e.turn === turn;
const recordOf = (id: string): SessionEvent[] =>
  readFileSync(join(box!.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];

function expectAllVerify(events: SessionEvent[]) {
  for (const request of requestEvents(events)) expect(rebuildRequest(events, Number(request.index))).toMatchObject({ ok: true });
}

/** A live session that ran one turn and was ended from the app. */
async function endedSession(wire: Wire): Promise<string> {
  wire.script({ chunks: ["First."], usage: { input: 1000, output: 10, cacheWrite: 1000 } });
  const started = await post("/api/sessions", { provider: wire.provider, model: wire.model, cwd: box!.work, permissionLevel: "allow-edits" });
  expect(started.status).toBe(201);
  const { id } = (await started.json()) as any;
  const events = await stream(id);
  expect((await post(`/api/sessions/${id}/messages`, { text: "first" })).status).toBe(202);
  await events.until(turnEnded(1));
  expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);
  await events.until((e) => e.type === "session_ended");
  return id;
}

for (const [name, setUp] of Object.entries(WIRES)) {
  test(`${name}: end from the app, then POST /api/sessions/:id/continue; it answers as a start does, and both sides of the break verify`, async () => {
    box = sandbox();
    const wire = await setUp(box);
    core = await serve(box, { ...wire.env, QM_RETRY_BASE_MS: "0" });
    const id = await endedSession(wire);
    expect((await core.json(`/api/sessions/${id}`)).session).toMatchObject({ status: "ended", endReason: "user_exit" });

    const continued = await post(`/api/sessions/${id}/continue`);
    expect(continued.status).toBe(201);
    const body: any = await continued.json();
    // As POST /api/sessions answers: the id, the record, and the live session, on its recorded settings.
    expect(body).toEqual({
      id,
      record: join(box.home, "sessions", `${id}.jsonl`),
      session: { id, record: join(box.home, "sessions", `${id}.jsonl`), provider: wire.provider, model: wire.model, cwd: box.work, permissionLevel: "allow-edits", busy: false, queue: [],
        // What the composer's model menu starts from (ADR-0018): the recorded model, as it is in effect.
        modelChoice: expect.objectContaining({ provider: wire.provider, model: wire.model }) },
    });
    // Running again, until its next session_end.
    expect((await core.json(`/api/sessions/${id}`)).session).toMatchObject({ status: "running", continued: 1 });
    expect((await core.json("/api/sessions")).sessions.find((s: any) => s.id === id)).toMatchObject({ status: "running" });

    const events = await stream(id);
    const opened = await events.until((e) => e.type === "stream_opened");
    expect(opened).toMatchObject({ session: { id, busy: false } });
    // The exchange so far ends at the break.
    expect(opened.exchange.map((item: any) => item.kind).slice(-2)).toEqual(["session_end", "continued"]);

    wire.script({ chunks: ["Second."], usage: { input: 50, output: 5, cacheRead: 1000 } });
    expect((await post(`/api/sessions/${id}/messages`, { text: "second" })).status).toBe(202);
    const usage = await events.until(turnEnded(2)).then(() => events.events.find((e) => e.type === "turn_usage"));
    // Turns number on across the break, and the session's total takes in both.
    expect(usage.usage.turn).toBe(2);
    expect(usage.total).toMatchObject({ turns: 2 });
    expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);

    const record = recordOf(id);
    expect(record.map((e) => e.type).filter((t) => t === "session_end" || t === "session_resumed")).toEqual(["session_end", "session_resumed", "session_end"]);
    expectAllVerify(record);
    expect(requestEvents(record).map((r) => r.index)).toEqual([1, 2]);
    // The continued request carries all of the last one before the end.
    expect(prefixChange(wire.requests[0]!.json, wire.requests[1]!.json)).toBeNull();
    expect(wire.requests[1]!.json.messages.length).toBe(wire.requests[0]!.json.messages.length + 2);

    // The cost per session sums across the break.
    const cost = await core.json(`/api/sessions/${id}/cost`);
    expect(cost.turns.map((t: any) => t.turn)).toEqual([1, 2]);
    expect(cost.total.tokens.input).toBe(cost.turns[0].tokens.input + cost.turns[1].tokens.input);
    expect(cost.session).toMatchObject({ status: "ended", continued: 1 });
    const kinds = (await core.json(`/api/sessions/${id}`)).exchange.map((item: any) => item.kind);
    expect(kinds.filter((k: string) => k === "session_end" || k === "continued")).toEqual(["session_end", "continued", "session_end"]);
  }, 60_000);
}

test("two continues at once: only one wins (201), the other is told the session is running (409)", async () => {
  box = sandbox();
  const wire = await WIRES["anthropic messages"]!(box);
  core = await serve(box, wire.env);
  const id = await endedSession(wire);

  const answers = await Promise.all([post(`/api/sessions/${id}/continue`), post(`/api/sessions/${id}/continue`), post(`/api/sessions/${id}/continue`)]);
  expect(answers.map((a) => a.status).sort()).toEqual([201, 409, 409]);
  for (const lost of answers.filter((a) => a.status === 409)) {
    expect(await lost.json()).toMatchObject({ reason: "running", error: expect.stringContaining(`session ${id}`) });
  }
  expect(ofType(recordOf(id), "session_resumed")).toHaveLength(1);

  // And once running here, another continue is refused as running too.
  const again = await post(`/api/sessions/${id}/continue`);
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ reason: "running", error: `session ${id} is running; it can be continued once it has ended` });
});

test("a Handoff-ended session refuses with its Handoff; an unknown session is 404", async () => {
  box = sandbox();
  const wire = await WIRES["anthropic messages"]!(box);
  // Drafted on the command line, not started.
  wire.script({ chunks: ["Found it."] }, { chunks: ["## Goal\nRename the widget."] });
  expect((await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "find it\n/handoff\nq\n", wire.env)).code).toBe(0);
  const id = String(JSON.parse(readFileSync(box.recordFiles()[0]!, "utf8").split("\n")[0]!).sessionId);
  core = await serve(box, wire.env);

  const refused = await post(`/api/sessions/${id}/continue`);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({
    error: `session ${id} ended in a Handoff; start a new session from it with qm run --from ${id}`,
    reason: "handoff",
    handoff: { sessionId: id, startedSessionId: null },
  });
  expect(ofType(recordOf(id), "session_resumed")).toHaveLength(0);

  const unknown = await post("/api/sessions/20990101-000000-nosuch/continue");
  expect(unknown.status).toBe(404);
  expect(await unknown.json()).toMatchObject({ reason: "unknown" });
});
