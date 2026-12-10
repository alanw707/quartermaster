import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { exchange } from "../src/exchange.ts";
import { rebuildRequest, requestEvents } from "../src/requests.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Dialogs (milestone five, ticket 04): `ui.confirm`, `ui.select`,
 * `ui.input` and `ui.notify` from an extension, asked on the terminal by
 * `qm run` and through the stream and `POST /api/sessions/:id/dialogs/:dialogId`
 * by `qm serve`, each recorded as a `dialog` event.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
const FIXTURE = join(import.meta.dir, "fixtures", "extensions", "dialogs");

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  cpSync(FIXTURE, join(box.work, ".quartermaster", "extensions"), { recursive: true });
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const dialogsIn = (events: any[]) =>
  events.filter((e) => e.type === "dialog").map(({ seq: _s, time: _t, dialogId: _d, ...rest }) => rest);

test("qm run asks each kind on the terminal, and the answers are recorded", async () => {
  // An answer that will not do is asked again: "maybe", then "y"; "9", then "2".
  const result = await box.run(RUN, "/ask\nmaybe\ny\n9\n2\nAda\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("confirm=true select=green input=Ada");
  // notify is a line on stderr, naming the extension.
  expect(result.stderr).toContain("[ask] Three questions follow.");
  // The prompts, in the command line's words.
  expect(result.stdout).toContain("Go ahead?");
  expect(result.stdout).toContain("[y]es · [n]o");
  expect(result.stdout).toContain("1. red");
  expect(result.stdout).toContain("3. blue");
  expect(result.stdout).toContain("Your name (a name):");
  // Nothing went to the model.
  expect(fake.requests).toHaveLength(0);

  expect(dialogsIn(box.records()[0]!)).toEqual([
    { type: "dialog", by: "ask", kind: "notify", title: "Three questions follow.", level: "info" },
    { type: "dialog", by: "ask", kind: "confirm", title: "Go ahead?", message: "Three questions follow.", answer: true },
    { type: "dialog", by: "ask", kind: "select", title: "Pick a colour", options: ["red", "green", "blue"], answer: "green" },
    { type: "dialog", by: "ask", kind: "input", title: "Your name", placeholder: "a name", answer: "Ada" },
  ]);
}, 30_000);

test("qm run: input ending at a dialog answers undefined, recorded with no answer", async () => {
  const result = await box.run(RUN, "/ask\nn\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("confirm=false select=undefined input=undefined");
  const dialogs = dialogsIn(box.records()[0]!);
  expect(dialogs.map((d) => [d.kind, d.answer])).toEqual([
    ["notify", undefined],
    ["confirm", false],
    ["select", undefined],
    ["input", undefined],
  ]);
}, 30_000);

/** The stream of a session served by `core`: the events so far, and a wait for one. */
async function stream(id: string) {
  const response = await core!.api(`/api/sessions/${id}/events`);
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

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function startSession(): Promise<string> {
  core = await serve(box, env);
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(started.status).toBe(201);
  return ((await started.json()) as any).id;
}

test("qm serve sends each dialog on the stream and takes its answer by POST; the answers are recorded", async () => {
  const id = await startSession();
  const events = await stream(id);
  await events.until((e) => e.type === "stream_opened");
  const command = post(`/api/sessions/${id}/commands/ask`);

  const notified = await events.until((e) => e.type === "notified");
  expect(notified).toMatchObject({ by: "ask", message: "Three questions follow.", level: "info" });

  const confirm = await events.until((e) => e.type === "dialog_asked" && e.kind === "confirm");
  expect(confirm).toMatchObject({ by: "ask", title: "Go ahead?", message: "Three questions follow." });
  // An answer of the wrong type is refused; an unknown dialog is 404.
  expect((await post(`/api/sessions/${id}/dialogs/${confirm.dialogId}`, { answer: "yes" })).status).toBe(400);
  expect((await post(`/api/sessions/${id}/dialogs/nope`, { answer: true })).status).toBe(404);
  const answered = await post(`/api/sessions/${id}/dialogs/${confirm.dialogId}`, { answer: true });
  expect(answered.status).toBe(200);
  // Answered once only.
  expect((await post(`/api/sessions/${id}/dialogs/${confirm.dialogId}`, { answer: false })).status).toBe(409);
  expect(await events.until((e) => e.type === "dialog_answered" && e.dialogId === confirm.dialogId)).toMatchObject({ kind: "confirm", answer: true });

  const select = await events.until((e) => e.type === "dialog_asked" && e.kind === "select");
  expect(select.options).toEqual(["red", "green", "blue"]);
  // Not one of the options.
  expect((await post(`/api/sessions/${id}/dialogs/${select.dialogId}`, { answer: "purple" })).status).toBe(400);
  expect((await post(`/api/sessions/${id}/dialogs/${select.dialogId}`, { answer: "blue" })).status).toBe(200);

  const input = await events.until((e) => e.type === "dialog_asked" && e.kind === "input");
  expect(input.placeholder).toBe("a name");
  // No answer: cancelled.
  expect((await post(`/api/sessions/${id}/dialogs/${input.dialogId}`, {})).status).toBe(200);

  const done = await command;
  expect(done.status).toBe(200);
  expect(await done.json()).toEqual({ output: "confirm=true select=blue input=undefined" });
  await post(`/api/sessions/${id}/end`);

  expect(dialogsIn(box.records()[0]!)).toEqual([
    { type: "dialog", by: "ask", kind: "notify", title: "Three questions follow.", level: "info" },
    { type: "dialog", by: "ask", kind: "confirm", title: "Go ahead?", message: "Three questions follow.", answer: true },
    { type: "dialog", by: "ask", kind: "select", title: "Pick a colour", options: ["red", "green", "blue"], answer: "blue" },
    { type: "dialog", by: "ask", kind: "input", title: "Your name", placeholder: "a name" },
  ]);
}, 30_000);

test("a dialog open when the session ends answers undefined, recorded before session_end", async () => {
  const id = await startSession();
  const events = await stream(id);
  await events.until((e) => e.type === "stream_opened");
  const command = post(`/api/sessions/${id}/commands/ask`);
  const confirm = await events.until((e) => e.type === "dialog_asked" && e.kind === "confirm");

  // A stream opened now is told of the dialog waiting.
  const late = await stream(id);
  const opened = await late.until((e) => e.type === "stream_opened");
  expect(opened.session.dialogs).toEqual([expect.objectContaining({ dialogId: confirm.dialogId, kind: "confirm", title: "Go ahead?" })]);

  expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);
  expect(await events.until((e) => e.type === "dialog_answered")).toMatchObject({ dialogId: confirm.dialogId, ended: true });
  // The rest of the command's dialogs answer undefined at once: the session has ended.
  expect(await (await command).json()).toEqual({ output: "confirm=undefined select=undefined input=undefined" });

  const record = box.records()[0]!;
  const dialog = record.findIndex((e) => e.type === "dialog" && e.kind === "confirm");
  expect(record[dialog]).toMatchObject({ by: "ask", ended: true });
  expect("answer" in record[dialog]!).toBe(false);
  expect(record.findIndex((e) => e.type === "session_end")).toBeGreaterThan(dialog);
  // Nothing is recorded after the end.
  expect(record.at(-1)!.type).toBe("session_end");
}, 30_000);

test("a tool's dialog during a turn: qm run asks it, and the answer reaches the model in the tool result", async () => {
  fake.script({ chunks: [], toolUse: { id: "toolu_check_1", name: "use_tool", input: { name: "check", arguments: {} } } }, { chunks: ["Done."] });
  const result = await box.run(RUN, "check\ny\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("[ask] Carry on?");
  const toolResult = box.records()[0]!.find((e) => e.type === "tool_result") as any;
  expect(toolResult.message.content).toEqual([{ type: "text", text: "confirmed: true" }]);
  expect(dialogsIn(box.records()[0]!)).toEqual([{ type: "dialog", by: "ask", kind: "confirm", title: "Carry on?", answer: true }]);
  // The dialog sits between the call and its result; every request still rebuilds from the record and verifies (ADR-0003),
  // and its messages follow from the record's message events, one by one (the rebuild check, ADR-0013).
  const all = box.records()[0]!;
  const requests = requestEvents(all);
  expect(requests).toHaveLength(2);
  for (const request of requests) expect(rebuildRequest(all, request.index as number).ok).toBe(true);
  expect(new TextDecoder().decode((rebuildRequest(all, 2) as any).bytes)).toContain("confirmed: true");
  expect(checkRecord(all)).toEqual([]);
}, 30_000);

test("ending a session while a tool's dialog waits answers it undefined, and the turn ends", async () => {
  fake.script({ chunks: [], toolUse: { id: "toolu_check_1", name: "use_tool", input: { name: "check", arguments: {} } } }, { chunks: ["Done."] });
  const id = await startSession();
  const events = await stream(id);
  await events.until((e) => e.type === "stream_opened");
  expect((await post(`/api/sessions/${id}/messages`, { text: "check" })).status).toBe(202);
  await events.until((e) => e.type === "dialog_asked");
  // The session waits for the developer, as for a permission prompt.
  const listed = (await core!.json("/api/sessions")) as any;
  expect(JSON.stringify(listed)).toContain('"waiting"');

  expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);
  await events.until((e) => e.type === "session_ended");
  const record = box.records()[0]!;
  expect(record.find((e) => e.type === "dialog")).toMatchObject({ kind: "confirm", ended: true });
  expect(record.at(-1)!.type).toBe("session_end");
}, 30_000);

test("the Exchange shows each recorded dialog: who asked, what, and the answer", () => {
  const at = (seq: number, fields: Record<string, unknown>) => ({ seq, time: "t", type: "dialog", ...fields });
  expect(
    exchange([
      at(0, { by: "ask", kind: "notify", title: "Heads up.", level: "warning" }),
      at(1, { dialogId: "d1", by: "ask", kind: "confirm", title: "Go ahead?", message: "Sure?", answer: false }),
      at(2, { dialogId: "d2", by: "ask", kind: "select", title: "Pick", options: ["a", "b"], answer: "b" }),
      at(3, { dialogId: "d3", by: "ask", kind: "input", title: "Name", ended: true }),
    ]),
  ).toEqual([
    { time: "t", kind: "dialog", by: "ask", dialog: "notify", title: "Heads up.", level: "warning" },
    { time: "t", kind: "dialog", by: "ask", dialog: "confirm", title: "Go ahead?", message: "Sure?", answer: false },
    { time: "t", kind: "dialog", by: "ask", dialog: "select", title: "Pick", options: ["a", "b"], answer: "b" },
    { time: "t", kind: "dialog", by: "ask", dialog: "input", title: "Name", ended: true },
  ]);
});

test("qm run with steering on: a line typed while a tool's dialog waits answers the dialog, not the steering queue", async () => {
  fake.script({ chunks: [], toolUse: { id: "toolu_check_1", name: "use_tool", input: { name: "check", arguments: {} } } }, { chunks: ["Done."] });
  const child = box.spawn(RUN, { ...env, QM_TEST_STEERING: "1" });
  let out = "";
  let err = "";
  const decoder = new TextDecoder();
  const reading = Promise.all([
    (async () => { for await (const chunk of child.stdout) out += decoder.decode(chunk, { stream: true }); })(),
    (async () => { for await (const chunk of child.stderr) err += decoder.decode(chunk, { stream: true }); })(),
  ]);
  const until = async (read: () => string, wanted: string) => {
    const start = Date.now();
    while (!read().includes(wanted)) {
      if (Date.now() - start > 15_000) throw new Error(`timed out waiting for "${wanted}":\n${read()}`);
      await Bun.sleep(20);
    }
  };

  try {
    child.stdin.write("check\n");
    child.stdin.flush();
    await until(() => out, "[ask] Carry on?");
    child.stdin.write("y\n");
    child.stdin.flush();
    await until(() => out, "Done.");
    child.stdin.end();
    expect(await child.exited).toBe(0);
    await reading;
  } finally {
    // A hung qm would hold the sandbox folder open at cleanup.
    child.kill();
  }

  expect(err).not.toContain("queued");
  const toolResult = box.records()[0]!.find((e) => e.type === "tool_result") as any;
  expect(toolResult.message.content).toEqual([{ type: "text", text: "confirmed: true" }]);
  expect(dialogsIn(box.records()[0]!)).toEqual([{ type: "dialog", by: "ask", kind: "confirm", title: "Carry on?", answer: true }]);
}, 30_000);
