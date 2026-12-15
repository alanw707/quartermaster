import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeCodex, loginToFakeCodex } from "./fake-codex.ts";
import { startFakeCopilot } from "./fake-copilot.ts";
import { contextOverflow, failure, startFakeProvider, type ScriptedProvider } from "./fake-provider.ts";
import { BUILTIN_HANDOFF_INSTRUCTION, sandbox, type Sandbox } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";
import { ruleBuiltHandoff } from "../src/handoff.ts";

/**
 * When drafting fails (ticket 05): a drafting request that fails at the
 * context limit gets a Handoff built by fixed rules from the record; any
 * other failure, after the usual retries, offers `[r]etry drafting · [b]uild
 * by fixed rules`; Ctrl+C during drafting records no Handoff and the session
 * carries on. Run against each provider's wire.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

type Chat = Omit<ScriptedProvider, "handle">;

type Variant = {
  name: string;
  start(box: Sandbox): Promise<{ chat: Chat; env: Record<string, string>; stop(): Promise<void> }>;
  run: string[];
};

const VARIANTS: Variant[] = [
  {
    name: "anthropic (Anthropic messages)",
    async start(box) {
      const fake = startFakeProvider();
      await box.run(["login", "anthropic"], KEY + "\n");
      return { chat: fake, env: { QM_ANTHROPIC_BASE_URL: fake.url }, stop: fake.stop };
    },
    run: ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "allow-edits"],
  },
  {
    name: "copilot gpt-4.1 (chat completions)",
    async start(box) {
      const fake = startFakeCopilot();
      await box.run(["login", "copilot"], "", fake.env);
      return { chat: fake.chat, env: fake.env, stop: fake.stop };
    },
    run: ["run", "--provider", "copilot", "--model", "gpt-4.1", "--permissions", "allow-edits"],
  },
  {
    name: "codex gpt-5.4 (Codex responses)",
    async start(box) {
      const fake = startFakeCodex();
      await loginToFakeCodex(box, fake);
      return { chat: fake.chat, env: fake.env, stop: fake.stop };
    },
    run: ["run", "--provider", "codex", "--model", "gpt-5.4", "--permissions", "allow-edits"],
  },
];

const HANDOFF = [
  "## Goal\nWrite the notes.",
  "## Done so far\nWrote notes.md.",
  "## Decisions made\nNone.",
  "## Files involved\nnotes.md",
  "## Next steps\nNone.",
  "## Open questions\nNone.",
].join("\n\n");

/** What the fixed rules build from the session the tests run: write notes.md, then reply. */
const RULE_BUILT = [
  "## Goal\nwrite the notes",
  "## Done so far\nLast assistant report (unverified; recheck before relying on it):\nWrote the notes.",
  "## Decisions made",
  "## Files involved\nSuccessful write or edit calls (not proof of correctness):\n- notes.md",
  "## Next steps",
  "## Open questions",
].join("\n\n");

/** The first turn of every test: one write, then a reply. */
const WRITE_TURN = [
  { chunks: [], toolUse: { name: "write", input: { path: "notes.md", content: "notes\n" } } },
  { chunks: ["Wrote the notes."] },
];

const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];

for (const variant of VARIANTS) {
  describe(variant.name, () => {
    let box: Sandbox;
    let fake: Awaited<ReturnType<Variant["start"]>>;

    afterEach(async () => {
      fake.chat.release();
      await fake.stop();
      box.cleanup();
    });

    async function setUp() {
      box = sandbox();
      fake = await variant.start(box);
    }

    test("a drafting request that fails at the context limit gets a Handoff built by fixed rules, marked rule-built", async () => {
      await setUp();
      fake.chat.script(...WRITE_TURN, contextOverflow());

      const result = await box.run(variant.run, "write the notes\n/handoff\nq\n", fake.env);

      expect(result.code).toBe(0);
      // The overflow is not retried, and nothing is asked: the fallback follows at once.
      expect(fake.chat.requests).toHaveLength(3);
      expect(result.stdout).not.toContain("[r]etry");
      expect(result.stderr).toContain("context limit");
      expect(result.stdout).toContain(`--- Handoff (rule-built) ---\n${RULE_BUILT}\n---`);
      expect(result.stdout).toContain("[s]tart · [e]dit · [q]uit");

      const events = box.records()[0]!;
      const handoff = ofType(events, "handoff");
      expect(handoff).toHaveLength(1);
      expect(handoff[0]).toMatchObject({ text: RULE_BUILT, drafted: "rules", instruction: BUILTIN_HANDOFF_INSTRUCTION, template: { source: "builtin" } });
      expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });
    });

    test("a turn past the context limit says so, in each provider's real error shape", async () => {
      await setUp();
      fake.chat.script(contextOverflow());

      const result = await box.run(variant.run, "too much\n/exit\n", fake.env);

      expect(result.code).toBe(0);
      expect(result.stderr).toContain("The request is larger than the model's context window. Nothing was compacted (ADR-0002): start a new session to go on.");
    });

    test("another drafting failure offers retry or rules; retry drafts with the model", async () => {
      await setUp();
      fake.chat.script(...WRITE_TURN, failure({ status: 400, errorType: "invalid_request_error", errorMessage: "fake: malformed request" }), { chunks: [HANDOFF] });

      const result = await box.run(variant.run, "write the notes\n/handoff\nr\nq\n", fake.env);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("[r]etry drafting · [b]uild by fixed rules");
      expect(result.stdout).toContain(`--- Handoff ---\n${HANDOFF}\n---`);
      const events = box.records()[0]!;
      // Two drafting turns, each marked as written by Quartermaster.
      expect(ofType(events, "user_message").filter((e) => e.writtenBy === "quartermaster")).toHaveLength(2);
      expect(ofType(events, "handoff")).toEqual([expect.objectContaining({ text: HANDOFF, drafted: "model" })]);
      expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });
    });

    test("another drafting failure offers retry or rules; rules builds the Handoff from the record", async () => {
      await setUp();
      fake.chat.script(...WRITE_TURN, failure({ status: 400, errorType: "invalid_request_error", errorMessage: "fake: malformed request" }));

      const result = await box.run(variant.run, "write the notes\n/handoff\nb\nq\n", fake.env);

      expect(result.code).toBe(0);
      expect(fake.chat.requests).toHaveLength(3);
      expect(result.stdout).toContain("[r]etry drafting · [b]uild by fixed rules");
      expect(result.stdout).toContain(`--- Handoff (rule-built) ---\n${RULE_BUILT}\n---`);
      const events = box.records()[0]!;
      expect(ofType(events, "handoff")).toEqual([expect.objectContaining({ text: RULE_BUILT, drafted: "rules" })]);
      expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });
    });
  });
}

describe("anthropic only", () => {
  let box: Sandbox;
  let fake: ReturnType<typeof startFakeProvider>;
  const run = VARIANTS[0]!.run;

  afterEach(async () => {
    fake.release();
    await fake.stop();
    box.cleanup();
  });

  async function setUp() {
    box = sandbox();
    fake = startFakeProvider();
    await box.run(["login", "anthropic"], KEY + "\n");
  }

  test("a passing failure is retried as usual before the choice is offered", async () => {
    await setUp();
    fake.script(...WRITE_TURN, failure({ status: 503 }), failure({ status: 503 }));
    const env = { QM_ANTHROPIC_BASE_URL: fake.url, QM_MAX_RETRIES: "1", QM_RETRY_BASE_MS: "1" };

    const result = await box.run(run, "write the notes\n/handoff\nb\n", env);

    expect(result.code).toBe(0);
    expect(fake.requests).toHaveLength(4);
    expect(result.stderr).toContain("retry 1 of 1");
    expect(result.stdout).toContain("[r]etry drafting · [b]uild by fixed rules");
    expect(ofType(box.records()[0]!, "handoff")).toEqual([expect.objectContaining({ drafted: "rules" })]);
  });

  test("a drafting reply with no text offers the same choice", async () => {
    await setUp();
    fake.script(...WRITE_TURN, { chunks: [] });

    const result = await box.run(run, "write the notes\n/handoff\nb\n", { QM_ANTHROPIC_BASE_URL: fake.url });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("[r]etry drafting · [b]uild by fixed rules");
    expect(ofType(box.records()[0]!, "handoff")).toEqual([expect.objectContaining({ text: RULE_BUILT, drafted: "rules" })]);
  });

  test("input ending at the choice records no Handoff, and the session ends as usual", async () => {
    await setUp();
    fake.script(...WRITE_TURN, failure({ status: 400, errorType: "invalid_request_error", errorMessage: "fake: malformed request" }));

    const result = await box.run(run, "write the notes\n/handoff\n", { QM_ANTHROPIC_BASE_URL: fake.url });

    expect(result.code).toBe(0);
    expect(result.stderr).toContain("no Handoff was drafted");
    const events = box.records()[0]!;
    expect(ofType(events, "handoff")).toHaveLength(0);
    expect(ofType(events, "session_end")).toEqual([expect.objectContaining({ reason: "user_exit" })]);
  });

  test("Ctrl+C during drafting ends the drafting turn as interrupted, records no Handoff, and the session carries on", async () => {
    await setUp();
    const trigger = join(box.home, "interrupt-now");
    const env = { QM_ANTHROPIC_BASE_URL: fake.url, QM_TEST_INTERRUPT_FILE: trigger };
    fake.script(...WRITE_TURN, { chunks: ["## Goal\n", "never sent."], holdLast: true }, { chunks: ["Carrying on."] });

    const child = box.spawn(run, env);
    const out = watch(child.stdout);
    const err = watch(child.stderr);
    child.stdin.write("write the notes\n/handoff\n");
    child.stdin.flush();
    // The drafting reply is not streamed to stdout (it is printed once, whole); its request reaching
    // the provider says the drafting turn is under way.
    await err.until("drafting a Handoff");
    for (const end = Date.now() + 10_000; fake.requests.length < WRITE_TURN.length + 1; await Bun.sleep(10)) {
      if (Date.now() > end) throw new Error(`the drafting request never came; ${fake.requests.length} requests`);
    }
    writeFileSync(trigger, "");
    await err.until("interrupted");
    child.stdin.write("carry on\n");
    child.stdin.end();
    expect(await child.exited).toBe(0);
    await Promise.all([out.finished, err.finished]);

    expect(out.text).toContain("Carrying on.");
    expect(out.text).not.toContain("[r]etry");
    expect(out.text).not.toContain("--- Handoff");
    expect(existsSync(trigger)).toBe(false);
    const events = box.records()[0]!;
    expect(ofType(events, "interrupt")).toHaveLength(1);
    expect(ofType(events, "handoff")).toHaveLength(0);
    expect(ofType(events, "session_end")).toEqual([expect.objectContaining({ reason: "user_exit" })]);
  });
});

describe("ruleBuiltHandoff", () => {
  const user = (text: string, marker = {}) => ({ type: "user_message", message: { role: "user", content: [{ type: "text", text }] }, ...marker });
  const reply = (text: string, stopReason = "stop") => ({ type: "assistant_message", message: { role: "assistant", content: text ? [{ type: "text", text }] : [], stopReason } });
  const call = (id: string, name: string, path: string) => ({ type: "tool_call", toolCallId: id, name, arguments: { path } });
  const result = (id: string, isError = false) => ({ type: "tool_result", message: { role: "toolResult", toolCallId: id, isError, content: [] } });
  const drafting = { writtenBy: "quartermaster", purpose: "handoff", instruction: BUILTIN_HANDOFF_INSTRUCTION };

  test("takes the first user message, the files written or edited, and the last reply outside drafting turns", () => {
    const events = [
      { type: "session_start" },
      user("Unverified advice", { by: "memory" }),
      user("Prior checks", { by: "quartermaster" }),
      user("rename the widget"),
      call("1", "write", "a.ts"), result("1"),
      call("2", "edit", "b.ts"), result("2"),
      call("3", "edit", "a.ts"), result("3"),
      call("4", "write", "denied.ts"), result("4", true),
      call("5", "read", "c.ts"), result("5"),
      reply("Renamed it."),
      user("and now?"),
      reply("All done."),
      user("Write a Handoff", drafting),
      call("6", "write", "drafted.md"), result("6"),
      reply("## Goal\npartial", "aborted"),
      user("Write a Handoff", drafting),
      reply("", "error"),
      user("try once more"),
      reply("Half a rep", "error"),
    ] as unknown as SessionEvent[];

    expect(ruleBuiltHandoff(events)).toBe(
      ["## Goal\nrename the widget", "## Done so far\nLast assistant report (unverified; recheck before relying on it):\nAll done.", "## Decisions made", "## Files involved\nSuccessful write or edit calls (not proof of correctness):\n- a.ts\n- b.ts", "## Next steps", "## Open questions"].join("\n\n"),
    );
  });

  test("in a session started from a Handoff, Goal is that Handoff's Goal, not the whole Handoff", () => {
    const earlier = ["## Goal\nRename the widget.", "## Done so far\nFound it.", "## Open questions\nNone."].join("\n\n");
    const events = [
      { type: "session_start" },
      { type: "started_from", sessionId: "old", text: earlier },
      user(earlier),
      reply("Renamed it."),
    ] as unknown as SessionEvent[];
    expect(ruleBuiltHandoff(events)).toStartWith("## Goal\nRename the widget.\n\n## Done so far\nLast assistant report (unverified; recheck before relying on it):\nRenamed it.\n\n");
  });

  test("keeps a developer workflow request, not a preceding recall, as the goal", () => {
    const events = [user("memory guess", { by: "memory" }), user("check failed", { by: "quartermaster", notice: "workflow" }), user("stage text", { by: "quartermaster", notice: "workflow", typed: "/workflow fix repair the build" })];
    expect(ruleBuiltHandoff(events as unknown as SessionEvent[])).toStartWith("## Goal\n/workflow fix repair the build\n");
  });

  test("keeps evidence labels without inventing results for an empty record", () => {
    expect(ruleBuiltHandoff([{ type: "session_start" }] as unknown as SessionEvent[])).toBe(
      ["## Goal", "## Done so far\nLast assistant report (unverified; recheck before relying on it):", "## Decisions made", "## Files involved\nSuccessful write or edit calls (not proof of correctness):", "## Next steps", "## Open questions"].join("\n\n"),
    );
  });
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
