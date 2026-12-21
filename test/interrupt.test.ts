import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let trigger: string;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  trigger = join(box.home, "interrupt-now");
  // The test-only way in to the same handler Ctrl+C reaches (see src/interrupt.ts).
  env = { QM_ANTHROPIC_BASE_URL: fake.url, QM_TEST_INTERRUPT_FILE: trigger };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  box.cleanup();
});

/** Reads a child's output stream as it arrives. */
function watch(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let done = false;
  const pump = (async () => {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    done = true;
  })();
  return {
    get text() {
      return text;
    },
    async until(wanted: string, timeoutMs = 15_000) {
      const start = Date.now();
      while (!text.includes(wanted)) {
        if (done) throw new Error(`stream ended without "${wanted}":\n${text}`);
        if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for "${wanted}":\n${text}`);
        await Bun.sleep(20);
      }
    },
    finished: pump,
  };
}

/** Press Ctrl+C, as far as qm can tell: it handles this exactly as it handles SIGINT. */
async function interrupt() {
  writeFileSync(trigger, "");
  const start = Date.now();
  // qm deletes the file once it has acted on it.
  while (existsSync(trigger)) {
    if (Date.now() - start > 5_000) throw new Error("qm never picked up the interrupt");
    await Bun.sleep(10);
  }
}

const types = (events: any[], wanted: string[]) => events.map((e) => e.type).filter((t) => wanted.includes(t));

test("Ctrl+C during a streaming reply stops the turn, records it with the partial reply, and the next turn verifies", async () => {
  fake.script({ chunks: ["Partial ", "never sent."], holdLast: true }, { chunks: ["Second reply."] });

  const child = box.spawn(RUN, env);
  const out = watch(child.stdout);
  const err = watch(child.stderr);
  child.stdin.write("first question\n");
  child.stdin.flush();
  await out.until("Partial");
  expect(fake.lastChunkSent()).toBe(false);

  await interrupt();
  await err.until("interrupted");
  // The session stayed open: the next line is a new turn.
  child.stdin.write("second question\n");
  child.stdin.end();
  expect(await child.exited).toBe(0);
  await Promise.all([out.finished, err.finished]);

  expect(out.text).toContain("Second reply.");
  expect(out.text).not.toContain("never sent.");
  expect(err.text).not.toContain("the provider request failed");
  expect(fake.requests).toHaveLength(2);

  const events = box.records()[0]! as any[];
  expect(types(events, ["user_message", "assistant_message", "interrupt", "turn_usage", "session_end"])).toEqual([
    "user_message", "interrupt", "assistant_message", "turn_usage",
    "user_message", "assistant_message", "turn_usage",
    "session_end",
  ]);
  const mark = events.find((e) => e.type === "interrupt");
  expect(mark).toMatchObject({ turn: 1, during: "reply" });
  const partial = events.find((e) => e.type === "assistant_message");
  expect(partial.message.stopReason).toBe("aborted");
  expect(partial.message.content[0].text).toBe("Partial ");
  expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "user_exit" });

  // The usage chunk never came, but the provider read the prompt and wrote part
  // of a reply: that turn is counted locally and says so, not left at zero.
  const [cut] = events.filter((e) => e.type === "turn_usage");
  expect(cut.requests).toBe(1);
  expect(cut.countedLocally).toBe(true);
  expect(cut.tokens.input).toBeGreaterThan(0);
  expect(cut.tokens.output).toBe(2); // "Partial " is 8 characters
  expect(err.text).toMatch(/turn 1 tokens: [\d,]+ input, 2 output, 0 cached-read, 0 cache-write \(counted locally\)/);

  // The request after the interruption was a valid one and rebuilds from the record.
  const second = fake.requests[1]!;
  const sent = JSON.stringify(second.json.messages);
  expect(sent).toContain("first question");
  expect(sent).toContain("second question");
  const id = basename(box.recordFiles()[0]!, ".jsonl");
  const reprinted = await box.run(["request", id, "2"], "", env);
  expect(reprinted.code).toBe(0);
  expect(reprinted.stderr).toContain("Verified:");
  expect(reprinted.stdout).toBe(new TextDecoder().decode(second.bytes));
});

test("Ctrl+C during a shell command stops it and the processes it started", async () => {
  // The command starts a grandchild process and waits on it, so killing only the shell would leave it running.
  const command =
    "$p = Start-Process -FilePath ping -ArgumentList '-n','120','127.0.0.1' -PassThru -WindowStyle Hidden; " +
    "Set-Content -Path child.pid -Value $p.Id; $p.WaitForExit()";
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command } } },
    { chunks: ["After the interruption."] },
  );

  const child = box.spawn(RUN, env);
  const out = watch(child.stdout);
  const err = watch(child.stderr);
  child.stdin.write("run something long\ny\n");
  child.stdin.flush();

  const pidFile = join(box.work, "child.pid");
  const start = Date.now();
  while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8").trim()) {
    if (Date.now() - start > 20_000) throw new Error(`the command never started:\n${out.text}\n${err.text}`);
    await Bun.sleep(50);
  }
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  expect(isRunning(pid)).toBe(true);

  await interrupt();
  await err.until("interrupted");
  expect(isRunning(pid)).toBe(false);

  child.stdin.write("carry on\n");
  child.stdin.end();
  expect(await child.exited).toBe(0);
  await Promise.all([out.finished, err.finished]);
  expect(out.text).toContain("After the interruption.");

  const events = box.records()[0]! as any[];
  expect(types(events, ["tool_call", "permission", "interrupt", "tool_result", "turn_usage", "user_message"])).toEqual([
    "user_message", "tool_call", "permission", "interrupt", "tool_result", "turn_usage", "user_message", "turn_usage",
  ]);
  expect(events.find((e) => e.type === "interrupt")).toMatchObject({ turn: 1, during: "tool", toolCallId: "toolu_s1" });
  const result = events.find((e) => e.type === "tool_result");
  expect(result.message.isError).toBe(true);
  expect(result.message.content[0].text).toContain("interrupted");
  // The interrupted turn sent no further request; the next turn's request carries the tool result.
  expect(fake.requests).toHaveLength(2);
  const id = basename(box.recordFiles()[0]!, ".jsonl");
  const reprinted = await box.run(["request", id, "2"], "", env);
  expect(reprinted.code).toBe(0);
  expect(reprinted.stdout).toBe(new TextDecoder().decode(fake.requests[1]!.bytes));
});

test("Ctrl+C at a permission prompt denies the call, ends the turn, and the next line is the next turn", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "never.txt", content: "no" } } },
    { chunks: ["Next turn."] },
  );

  const child = box.spawn(RUN, env);
  const out = watch(child.stdout);
  const err = watch(child.stderr);
  child.stdin.write("write a file\n");
  child.stdin.flush();
  await out.until("Allow? [y]es · [n]o · [a]lways");

  await interrupt();
  await err.until("interrupted");
  child.stdin.write("next question\n");
  child.stdin.end();
  expect(await child.exited).toBe(0);
  await Promise.all([out.finished, err.finished]);

  expect(existsSync(join(box.work, "never.txt"))).toBe(false);
  expect(out.text).toContain("Next turn.");
  const events = box.records()[0]! as any[];
  expect(events.find((e) => e.type === "permission")).toMatchObject({ toolCallId: "toolu_w1", decision: "denied", by: "interrupt" });
  expect(events.find((e) => e.type === "interrupt")).toMatchObject({ during: "permission", toolCallId: "toolu_w1" });
  // The line typed after the interruption went to a turn, not to the abandoned prompt.
  expect(events.filter((e) => e.type === "user_message").map((e) => e.message.content.map((p: any) => p.text).join(""))).toEqual(["write a file", "next question"]);
  expect(fake.requests).toHaveLength(2);
});

test("a qm process killed mid-turn leaves a record that reading commands open, ignoring a torn last line with a notice", async () => {
  fake.script({ chunks: ["Doomed ", "reply."], holdLast: true });

  const child = box.spawn(RUN, env);
  const out = watch(child.stdout);
  child.stdin.write("question\n");
  child.stdin.flush();
  await out.until("Doomed");
  // Outright, with no chance to clean up: TerminateProcess on Windows.
  child.kill("SIGKILL");
  await child.exited;

  const [file] = box.recordFiles();
  const id = basename(file!, ".jsonl");
  const events = box.records()[0]! as any[];
  expect(types(events, ["session_start", "user_message", "request", "session_end"])).toEqual(["session_start", "user_message", "request"]);

  const whole = await box.run(["request", id, "1"], "", env);
  expect(whole.code).toBe(0);
  expect(whole.stderr).toContain("Verified:");
  expect(whole.stdout).toBe(new TextDecoder().decode(fake.requests[0]!.bytes));

  // A process stopped part-way through an append leaves half a line.
  appendFileSync(file!, '{"seq":99,"time":"2026-12-08T10:00:00.000Z","type":"assistant_mes');
  const torn = await box.run(["request", id, "1"], "", env);
  expect(torn.code).toBe(0);
  expect(torn.stderr).toContain("Verified:");
  expect(torn.stderr).toMatch(/last line .*incomplete.*ignored/i);
  expect(torn.stdout).toBe(whole.stdout);
});

function isRunning(pid: number): boolean {
  const result = Bun.spawnSync(["tasklist", "/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"], { stdout: "pipe", stderr: "ignore" });
  return result.stdout.toString().includes(`"${pid}"`);
}

test("Ctrl+C twice at the prompt ends the session, however long the pause between the presses", async () => {
  const child = box.spawn(RUN, env);
  const err = watch(child.stderr);
  await err.until("Record:");

  await interrupt();
  await err.until("Press Ctrl+C again");
  // Longer than a person might take to read the hint; the old two-second window printed it again here.
  await Bun.sleep(2_500);
  // This press ends qm, which exits before it can delete the trigger file.
  writeFileSync(trigger, "");

  expect(await child.exited).toBe(130);
  await err.finished;
  expect(err.text.split("Press Ctrl+C again")).toHaveLength(2);
  expect((box.records()[0] as any[]).at(-1)).toMatchObject({ type: "session_end", reason: "interrupt" });
}, 15_000);

test("a line entered between two presses at the prompt starts over: the second press only shows the hint again", async () => {
  fake.script({ chunks: ["Reply."] });
  const child = box.spawn(RUN, env);
  const out = watch(child.stdout);
  const err = watch(child.stderr);
  await err.until("Record:");

  await interrupt();
  await err.until("Press Ctrl+C again");
  child.stdin.write("a question\n");
  child.stdin.flush();
  await out.until("Reply.");
  await err.until("turn 1 cost");
  await interrupt();
  await eventually("the third hint", () => err.text.split("Press Ctrl+C again").length === 3, { state: () => err.text });
  child.stdin.end();

  expect(await child.exited).toBe(0);
  await err.finished;
  expect(err.text.split("Press Ctrl+C again")).toHaveLength(3);
  expect((box.records()[0] as any[]).at(-1)).toMatchObject({ type: "session_end", reason: "user_exit" });
}, 15_000);
