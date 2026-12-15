import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { basename, join } from "node:path";
import { contextOverflow, failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { BUILTIN_HANDOFF_INSTRUCTION, sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { createHash } from "node:crypto";

/**
 * Handoffs through `qm serve` (ticket 07): requesting one in a running
 * session, reading a session's Handoff, and starting a session from it with
 * edited text and other settings, driven over HTTP as the app drives it,
 * against the fake provider. The core operations are those `qm run` calls.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = { provider: "anthropic", model: "claude-sonnet-4-5" };

const HANDOFF = [
  "## Goal\nRename the widget.",
  "## Done so far\nFound the widget in src/widget.ts.",
  "## Decisions made\nNone.",
  "## Files involved\nsrc/widget.ts",
  "## Next steps\nRename it.",
  "## Open questions\nNone.",
].join("\n\n");

const RULE_BUILT = [
  "## Goal\nfind the widget",
  "## Done so far\nLast assistant report (unverified; recheck before relying on it):\nFound it in src/widget.ts.",
  "## Decisions made",
  "## Files involved\nSuccessful write or edit calls (not proof of correctness):",
  "## Next steps",
  "## Open questions",
].join("\n\n");

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const env = () => ({ QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
const startCore = async () => (core = await serve(box, env()));

const post = (path: string, body: unknown) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function start(fields: Record<string, unknown> = {}): Promise<{ id: string; record: string }> {
  const response = await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "ask", ...fields });
  const body: any = await response.json();
  if (response.status !== 201) throw new Error(`start: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

/** An open event stream: the events read so far, and a way to wait for one. */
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
    async until(fits: (event: any) => boolean, ms = 10_000): Promise<any> {
      for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(10)) {
        const found = events.find(fits);
        if (found) return found;
      }
      throw new Error(`no such event; got ${JSON.stringify(events)}`);
    },
  };
}

const turnEnded = (turn: number) => (e: any) => e.type === "turn_ended" && e.turn === turn;
const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
/** Wait for a session's first turn to end, from its record: a stream opened after a start may miss it. */
async function firstTurnDone(id: string, ms = 10_000): Promise<void> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(10)) {
    if (recordOf(id).some((e) => e.type === "turn_usage")) return;
  }
  throw new Error(`session ${id} has no turn_usage`);
}
const userText = (request: any) => request.json.messages.filter((m: any) => m.role === "user").map((m: any) => m.content.map((p: any) => p.text).join(""));

/** A running session that has had one turn, with its stream open. */
async function sessionWithOneTurn(fields: Record<string, unknown> = {}) {
  const { id } = await start(fields);
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "find the widget" });
  await events.until(turnEnded(1));
  return { id, events };
}

test("a Handoff requested in a running session is drafted as its last turn, labelled, then ready, and the session ends with reason handoff", async () => {
  fake.script({ chunks: ["Found it in src/widget.ts."], usage: { input: 1000, output: 100 } }, { chunks: [HANDOFF], usage: { input: 1200, output: 300 } });
  await startCore();
  const { id, events } = await sessionWithOneTurn({ permissionLevel: "allow-edits" });

  const asked = await post(`/api/sessions/${id}/handoff`, {});
  expect(asked.status).toBe(202);
  expect(await asked.json()).toEqual({ handoff: "drafting" });

  const ready = await events.until((e) => e.type === "handoff_ready");
  await events.until((e) => e.type === "session_ended");
  // The drafting turn is announced with the message Quartermaster wrote, then streams as any turn does.
  const drafting = events.events.find((e) => e.type === "handoff_drafting");
  expect(drafting).toEqual({ type: "handoff_drafting", label: "Handoff requested by Quartermaster", text: expect.any(String) });
  // The built-in instruction, unchanged: its hash is the constant instruction's.
  expect("sha256:" + createHash("sha256").update(drafting.text).digest("hex")).toBe(BUILTIN_HANDOFF_INSTRUCTION.hash);
  const after = events.events.slice(events.events.indexOf(drafting));
  // (Warnings, such as no cache, may come after the usage.)
  expect(after.map((e) => e.type).filter((t) => t !== "text_delta" && t !== "warning")).toEqual(["handoff_drafting", "turn_started", "usage_progress", "turn_usage", "turn_ended", "handoff_ready", "session_ended"]);
  expect(ready.handoff).toEqual({
    sessionId: id,
    text: HANDOFF,
    drafted: "model",
    instruction: BUILTIN_HANDOFF_INSTRUCTION,
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    cwd: box.work,
    permissionLevel: "allow-edits",
    toolOutputCap: expect.any(Number),
    startedSessionId: null,
  });
  expect(events.events.at(-1)).toEqual({ type: "session_ended", reason: "handoff" });

  // Read back: the session's Handoff, not started; the session is no longer running.
  const read = await core!.json(`/api/sessions/${id}/handoff`);
  expect(read.handoff).toEqual(ready.handoff);
  expect((await core!.json(`/api/sessions/${id}`)).session.status).not.toBe("running");
  const record = recordOf(id);
  expect(record.filter((e) => e.type === "handoff")).toEqual([expect.objectContaining({ text: HANDOFF, drafted: "model" })]);
  expect(record.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });
  // The Exchange labels the drafting message.
  const exchange = (await core!.json(`/api/sessions/${id}`)).exchange;
  expect(exchange.filter((item: any) => item.kind === "user").map((item: any) => item.label ?? "you")).toEqual(["you", "Handoff requested by Quartermaster"]);
}, 30_000);

test("starting from a Handoff with edited text and another model opens a live session whose first message is the text alone; a second start is 409 naming it", async () => {
  fake.script(
    { chunks: ["Found it in src/widget.ts."], usage: { input: 1000, output: 100 } },
    { chunks: [HANDOFF], usage: { input: 1200, output: 300 } },
    { chunks: ["Renaming now."], usage: { input: 900, output: 50 } },
  );
  await startCore();
  const { id, events } = await sessionWithOneTurn();
  await post(`/api/sessions/${id}/handoff`, {});
  await events.until((e) => e.type === "session_ended");

  const folder = join(box.work, "elsewhere");
  mkdirSync(folder);
  const edited = HANDOFF.replace("Rename it.", "Rename it to gadget.");
  const started = await post(`/api/sessions/${id}/handoff/start`, {
    text: `  ${edited}\n`,
    provider: "anthropic",
    model: "claude-haiku-4-5",
    cwd: folder,
    permissionLevel: "allow-edits",
    thinking: "low",
    contextWindow: 200_000,
  });
  expect(started.status).toBe(201);
  const body: any = await started.json();
  expect(body.session).toMatchObject({ id: body.id, provider: "anthropic", model: "claude-haiku-4-5", cwd: folder, permissionLevel: "allow-edits", busy: true });
  expect((await core!.json(`/api/sessions/${body.id}`)).session.status).toBe("running");
  await firstTurnDone(body.id);

  // The first request holds only the edited Handoff after the system prompt and tools.
  const first = fake.requests[2]!;
  expect(first.json.model).toBe("claude-haiku-4-5");
  expect(userText(first)).toEqual([edited]);
  const record = recordOf(body.id);
  expect(record[0]).toMatchObject({ type: "session_start", model: "claude-haiku-4-5", cwd: folder, permissionLevel: "allow-edits" });
  // The thinking level and context window chosen for the new session are its own, as from the new-session form.
  expect(record[0]).toMatchObject({ settings: { thinking: "low" }, contextLimit: { tokens: 200_000 } });
  expect(record[1]).toMatchObject({ type: "started_from", sessionId: id, text: edited });
  // The old record is untouched by the start; its Handoff now names the session it started.
  expect((await core!.json(`/api/sessions/${id}/handoff`)).handoff.startedSessionId).toBe(body.id);

  const again = await post(`/api/sessions/${id}/handoff/start`, {});
  expect(again.status).toBe(409);
  const refused: any = await again.json();
  expect(refused.startedSessionId).toBe(body.id);
  expect(refused.error).toContain(body.id);
  expect(fake.requests).toHaveLength(3);
  expect(box.recordFiles()).toHaveLength(2);
}, 30_000);

test("a past session's Handoff, left unstarted by qm run, is read and started later through the API with its own settings", async () => {
  fake.script(
    { chunks: ["Found it in src/widget.ts."], usage: { input: 1000, output: 100 } },
    { chunks: [HANDOFF], usage: { input: 1200, output: 300 } },
    { chunks: ["Carrying on."], usage: { input: 900, output: 50 } },
  );
  const run = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "allow-edits"], "find the widget\n/handoff\nq\n", env());
  expect(run.code).toBe(0);
  const id = basename(box.recordFiles()[0]!, ".jsonl");
  await startCore();

  const read = await core!.json(`/api/sessions/${id.slice(0, 8)}/handoff`);
  expect(read.handoff).toMatchObject({ sessionId: id, text: HANDOFF, drafted: "model", model: "claude-sonnet-4-5", permissionLevel: "allow-edits", startedSessionId: null });
  const list = await core!.json("/api/sessions");
  expect(list.sessions.find((s: any) => s.id === id).statusText).toBe("ended, Handoff not started");

  const started = await post(`/api/sessions/${id}/handoff/start`, {});
  expect(started.status).toBe(201);
  const body: any = await started.json();
  // Nothing chosen: the old session's settings.
  expect(body.session).toMatchObject({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" });
  await firstTurnDone(body.id);
  expect(userText(fake.requests[2]!)).toEqual([HANDOFF]);
  expect(recordOf(body.id)[1]).toMatchObject({ type: "started_from", sessionId: id, text: HANDOFF });
}, 30_000);

test("a session with no Handoff has none to read or start from, and a Handoff cannot be asked of a session not running or mid-turn", async () => {
  fake.script({ chunks: ["Found ", "it."], holdLast: true });
  await startCore();
  const { id } = await start();
  const events = await stream(id);

  expect((await core!.json(`/api/sessions/${id}/handoff`)).handoff).toBeNull();
  expect((await post(`/api/sessions/${id}/handoff/start`, {})).status).toBe(404);
  expect((await post(`/api/sessions/no-such-session/handoff`, {})).status).toBe(404);
  expect((await core!.api(`/api/sessions/no-such-session/handoff`)).status).toBe(404);

  await post(`/api/sessions/${id}/messages`, { text: "find the widget" });
  await events.until((e) => e.type === "text_delta");
  const busy = await post(`/api/sessions/${id}/handoff`, {});
  expect(busy.status).toBe(409);
  fake.release();
  await events.until(turnEnded(1));
  expect(recordOf(id).some((e) => e.type === "handoff")).toBe(false);

  // An ended session can no longer be asked.
  await post(`/api/sessions/${id}/end`, {});
  expect((await post(`/api/sessions/${id}/handoff`, {})).status).toBe(404);
}, 30_000);

test("a start with bad settings is refused and starts nothing", async () => {
  fake.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] });
  await startCore();
  const { id, events } = await sessionWithOneTurn();
  await post(`/api/sessions/${id}/handoff`, {});
  await events.until((e) => e.type === "session_ended");

  for (const bad of [
    { text: "   " },
    { provider: "nobody" },
    // Another provider without a model: the old model is the old provider's.
    { provider: "copilot" },
    { model: "" },
    { permissionLevel: "everything" },
    { thinking: "hardest" },
    // A level and a window the model does not offer.
    { model: "claude-3-5-haiku-20241022", thinking: "high" },
    { contextWindow: 123 },
    { cwd: "relative/folder" },
    { cwd: join(box.work, "missing") },
  ]) {
    const response = await post(`/api/sessions/${id}/handoff/start`, bad);
    expect([JSON.stringify(bad), response.status]).toEqual([JSON.stringify(bad), 400]);
  }
  expect(box.recordFiles()).toHaveLength(1);
  expect((await core!.json(`/api/sessions/${id}/handoff`)).handoff.startedSessionId).toBeNull();
}, 30_000);

test("an automatic Handoff in a session from the app is drafted after the turn that reached the share, with the trigger's figures", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ contextCap: 1, handoff: { contextShare: 0.5 } }));
  fake.script({ chunks: ["Big turn."], usage: { input: 110_000, output: 1000 } }, { chunks: [HANDOFF], usage: { input: 112_000, output: 300 } });
  await startCore();
  const { id } = await start();
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "find the widget" });

  const ready = await events.until((e) => e.type === "handoff_ready");
  expect(ready.handoff).toMatchObject({ sessionId: id, text: HANDOFF, drafted: "model" });
  const drafting = events.events.find((e) => e.type === "handoff_drafting");
  expect(drafting.trigger).toBe("turn 1 context is 111,000 of 200,000 tokens (55.5%), at or past handoff.contextShare of 50%");
  await events.until((e) => e.type === "session_ended" && e.reason === "handoff");
}, 30_000);

test("a drafting failure offers its choice: retry drafting gives the Handoff, and the state is in the running session's entry meanwhile", async () => {
  fake.script(
    { chunks: ["Found it in src/widget.ts."] },
    failure({ status: 400, errorType: "invalid_request_error", errorMessage: "fake: malformed request" }),
    { chunks: [HANDOFF] },
  );
  await startCore();
  const { id, events } = await sessionWithOneTurn();
  await post(`/api/sessions/${id}/handoff`, {});

  const failed = await events.until((e) => e.type === "handoff_not_drafted");
  expect(failed).toEqual({ type: "handoff_not_drafted", reason: "failed", error: expect.stringContaining("fake: malformed request") });
  // The session is still open, and says a choice is waiting.
  expect((await core!.json(`/api/sessions/${id}/handoff`)).pending).toEqual({ state: "failed", reason: "failed", error: failed.error });
  expect((await core!.json(`/api/sessions/${id}`)).session.status).toBe("running");

  expect((await post(`/api/sessions/${id}/handoff`, {})).status).toBe(202);
  const ready = await events.until((e) => e.type === "handoff_ready");
  expect(ready.handoff).toMatchObject({ text: HANDOFF, drafted: "model" });
  expect(events.events.filter((e) => e.type === "handoff_drafting")).toHaveLength(2);
}, 30_000);

test("after a drafting failure, build by fixed rules ends the session with a rule-built Handoff; refused when no failure waits", async () => {
  fake.script({ chunks: ["Found it in src/widget.ts."] }, failure({ status: 400, errorType: "invalid_request_error", errorMessage: "fake: malformed request" }));
  await startCore();
  const { id, events } = await sessionWithOneTurn();
  expect((await post(`/api/sessions/${id}/handoff/rules`, {})).status).toBe(409);

  await post(`/api/sessions/${id}/handoff`, {});
  await events.until((e) => e.type === "handoff_not_drafted");
  const built = await post(`/api/sessions/${id}/handoff/rules`, {});
  expect(built.status).toBe(200);
  const body: any = await built.json();
  expect(body.handoff).toMatchObject({ sessionId: id, text: RULE_BUILT, drafted: "rules", startedSessionId: null });
  const ready = await events.until((e) => e.type === "handoff_ready");
  expect(ready.handoff).toEqual(body.handoff);
  await events.until((e) => e.type === "session_ended" && e.reason === "handoff");
  expect(recordOf(id).filter((e) => e.type === "handoff")).toEqual([expect.objectContaining({ drafted: "rules", text: RULE_BUILT })]);
}, 30_000);

test("a drafting request refused at the context limit is answered with a rule-built Handoff at once, flagged as such", async () => {
  fake.script({ chunks: ["Found it in src/widget.ts."] }, contextOverflow());
  await startCore();
  const { id, events } = await sessionWithOneTurn();
  await post(`/api/sessions/${id}/handoff`, {});
  const ready = await events.until((e) => e.type === "handoff_ready");
  expect(ready.contextLimit).toBe(true);
  expect(ready.handoff).toMatchObject({ drafted: "rules", text: RULE_BUILT });
  expect(events.events.some((e) => e.type === "handoff_not_drafted")).toBe(false);
}, 30_000);

test("an interrupt during drafting records no Handoff and leaves the session open for the next message", async () => {
  fake.script({ chunks: ["Found it."] }, { chunks: ["## Goal\n", "Rename"], holdLast: true }, { chunks: ["Still here."] });
  await startCore();
  const { id, events } = await sessionWithOneTurn();
  await post(`/api/sessions/${id}/handoff`, {});
  await events.until((e) => e.type === "text_delta" && e.text === "## Goal\n");

  expect(await (await post(`/api/sessions/${id}/interrupt`, {})).json()).toEqual({ outcome: "interrupted" });
  const cancelled = await events.until((e) => e.type === "handoff_not_drafted");
  expect(cancelled).toEqual({ type: "handoff_not_drafted", reason: "interrupted" });
  expect(recordOf(id).some((e) => e.type === "handoff")).toBe(false);
  expect((await core!.json(`/api/sessions/${id}/handoff`)).pending).toBeUndefined();

  expect((await post(`/api/sessions/${id}/messages`, { text: "carry on" })).status).toBe(202);
  await events.until(turnEnded(3));
  expect(events.events.some((e) => e.type === "session_ended")).toBe(false);
}, 30_000);

/** A raw request, so `Host` can be anything (fetch sets its own). */
function raw(url: string, method: string, headers: Record<string, string>, body?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("the Handoff resources refuse no token, a wrong token, a foreign Origin and a foreign Host, and nothing refused is acted on", async () => {
  fake.script({ chunks: ["Found it."] }, failure({ status: 400, errorType: "invalid_request_error", errorMessage: "fake: malformed request" }), { chunks: [HANDOFF] });
  await startCore();
  const { id, events } = await sessionWithOneTurn();
  await post(`/api/sessions/${id}/handoff`, {});
  await events.until((e) => e.type === "handoff_not_drafted");
  const requestsBefore = fake.requests.length;

  const port = new URL(core!.address).port;
  const json = { "content-type": "application/json" };
  const auth = { authorization: `Bearer ${core!.token}` };
  const routes = [
    { method: "GET", path: `/api/sessions/${id}/handoff` },
    { method: "POST", path: `/api/sessions/${id}/handoff`, body: "{}" },
    { method: "POST", path: `/api/sessions/${id}/handoff/rules`, body: "{}" },
    { method: "POST", path: `/api/sessions/${id}/handoff/start`, body: "{}" },
  ];
  for (const { method, path, body } of routes) {
    const url = core!.address + path;
    expect([path, await raw(url, method, { ...json }, body)]).toEqual([path, 401]);
    expect([path, await raw(url, method, { ...json, authorization: "Bearer not-the-token" }, body)]).toEqual([path, 401]);
    expect([path, await raw(url, method, { ...json, ...auth, origin: "http://evil.example" }, body)]).toEqual([path, 403]);
    expect([path, await raw(url, method, { ...json, ...auth, host: `evil.example:${port}` }, body)]).toEqual([path, 403]);
  }

  await Bun.sleep(200);
  expect(fake.requests.length).toBe(requestsBefore);
  expect(recordOf(id).some((e) => e.type === "handoff")).toBe(false);
  expect(box.recordFiles()).toHaveLength(1);
  // The choice still waits.
  expect((await core!.json(`/api/sessions/${id}/handoff`)).pending).toMatchObject({ state: "failed" });
}, 30_000);
