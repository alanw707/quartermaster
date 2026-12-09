import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { startFakeCopilot } from "./fake-copilot.ts";
import { startFakeProvider, type ScriptedProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";
import { HANDOFF_INSTRUCTION_VERSION } from "../src/handoff.ts";

/**
 * A Handoff on demand in `qm run` (ticket 02): `/handoff` drafts a Handoff in
 * a last turn of the session, the session ends with reason `handoff`, and
 * `[s]tart` opens a new session whose first message is the Handoff alone.
 * Run against two wire formats.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

type Chat = Omit<ScriptedProvider, "handle">;

type Variant = {
  name: string;
  start(box: Sandbox): Promise<{ chat: Chat; env: Record<string, string>; stop(): Promise<void> }>;
  run: string[];
  provider: string;
  model: string;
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
    provider: "anthropic",
    model: "claude-sonnet-4-5",
  },
  {
    name: "copilot gpt-4.1 (chat completions)",
    async start(box) {
      const fake = startFakeCopilot();
      await box.run(["login", "copilot"], "", fake.env);
      return { chat: fake.chat, env: fake.env, stop: fake.stop };
    },
    run: ["run", "--provider", "copilot", "--model", "gpt-4.1", "--permissions", "allow-edits"],
    provider: "copilot",
    model: "gpt-4.1",
  },
];

const HANDOFF = [
  "## Goal\nRename the widget.",
  "## Done so far\nFound the widget in src/widget.ts.",
  "## Decisions made\nKeep the old name as an alias.",
  "## Files involved\nsrc/widget.ts",
  "## Next steps\nRename it.",
  "## Open questions\nNone.",
].join("\n\n");

const sha256 = (bytes: Uint8Array | string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];
/** The text of a message as a wire format sends it: a string, or text parts. */
const textIn = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part: any) => part.text ?? "").join("")
      : "";

for (const variant of VARIANTS) {
  describe(variant.name, () => {
    let box: Sandbox;
    let fake: Awaited<ReturnType<Variant["start"]>>;

    afterEach(async () => {
      await fake.stop();
      box.cleanup();
    });

    async function setUp() {
      box = sandbox();
      fake = await variant.start(box);
    }

    test("/handoff drafts a Handoff in a last turn, marked as written by Quartermaster, and ends the session", async () => {
      await setUp();
      fake.chat.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] });

      const result = await box.run(variant.run, "find the widget\n/handoff\nq\n", fake.env);

      expect(result.code).toBe(0);
      expect(fake.chat.requests).toHaveLength(2);
      // The drafting request carries the whole session so far, then the drafting instruction.
      const drafting = JSON.stringify(fake.chat.requests[1]!.json);
      expect(drafting).toContain("find the widget");
      expect(drafting).toContain("Found it.");
      for (const section of ["Goal", "Done so far", "Decisions made", "Files involved", "Next steps", "Open questions"]) {
        expect(drafting).toContain(section);
      }

      const records = box.records();
      expect(records).toHaveLength(1);
      const events = records[0]!;
      const users = ofType(events, "user_message");
      expect(users).toHaveLength(2);
      expect(users[0].writtenBy).toBeUndefined();
      expect(users[1].writtenBy).toBe("quartermaster");
      expect(users[1].purpose).toBe("handoff");
      expect(users[1].instructionVersion).toBe(HANDOFF_INSTRUCTION_VERSION);

      // The drafting turn is costed like any turn.
      expect(ofType(events, "turn_usage")).toHaveLength(2);

      const handoff = ofType(events, "handoff");
      expect(handoff).toHaveLength(1);
      expect(handoff[0]).toMatchObject({ text: HANDOFF, drafted: "model", instructionVersion: users[1].instructionVersion });
      const tail = events.filter((e) => e.type !== "block" && e.type !== "request" && e.type !== "warning").slice(-3).map((e) => e.type);
      expect(tail).toEqual(["turn_usage", "handoff", "session_end"]);
      expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });

      // The Handoff itself is printed, as recorded, and the choices offered.
      expect(result.stdout).toContain(`--- Handoff ---\n${HANDOFF}\n---`);
      expect(result.stdout).toContain("[s]tart · [e]dit · [q]uit");
      // Printed once: the drafting reply is not streamed as well; a line says it is being drafted.
      expect(result.stdout.split(HANDOFF)).toHaveLength(2);
      expect(result.stderr).toContain("qm: drafting a Handoff (Ctrl+C stops it).");
    });

    test("the Exchange shows the drafting message as requested by Quartermaster, and the Inspector opens the drafting request", async () => {
      await setUp();
      fake.chat.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] });
      await box.run(variant.run, "find the widget\n/handoff\nq\n", fake.env);
      const id = String(box.records()[0]![0]!.sessionId);

      const core = await serve(box, fake.env);
      try {
        const items = (await core.json(`/api/sessions/${id}`)).exchange as any[];
        const users = items.filter((i) => i.kind === "user");
        expect(users[0]).toMatchObject({ text: "find the widget" });
        expect(users[0].requestedBy).toBeUndefined();
        expect(users[1]).toMatchObject({ requestedBy: "quartermaster", label: "Handoff requested by Quartermaster" });
        expect(items.at(-1)).toMatchObject({ kind: "session_end", reason: "handoff" });

        const drafting = await core.json(`/api/sessions/${id}/requests/2`);
        expect(drafting.index).toBe(2);
        expect(JSON.stringify(drafting)).toContain("Open questions");
      } finally {
        await core.stop();
      }
    });

    test("a drafting request that fails records no Handoff and leaves the session open", async () => {
      await setUp();
      // Only the first turn is scripted, so the fake rejects the drafting request.
      fake.chat.script({ chunks: ["Found it."] });

      const result = await box.run(variant.run, "find the widget\n/handoff\n", fake.env);

      expect(result.code).toBe(0);
      expect(result.stderr).toContain("no Handoff was drafted");
      expect(result.stdout).not.toContain("[s]tart");
      const events = box.records()[0]!;
      expect(ofType(events, "handoff")).toHaveLength(0);
      expect(ofType(events, "session_end")).toEqual([expect.objectContaining({ reason: "user_exit" })]);
    });

    test("quit leaves the old session ended with its Handoff unstarted, and starts no new session", async () => {
      await setUp();
      fake.chat.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] });

      const result = await box.run(variant.run, "find the widget\n/handoff\nq\n", fake.env);

      expect(result.code).toBe(0);
      expect(box.records()).toHaveLength(1);
      expect(fake.chat.requests).toHaveLength(2);
      expect(ofType(box.records()[0]!, "session_end")).toHaveLength(1);
    });

    test("start opens a new session from the Handoff, whose first request holds only the system prompt, tools and the Handoff", async () => {
      await setUp();
      fake.chat.script({ chunks: ["Found it."] }, { chunks: [HANDOFF] }, { chunks: ["Renaming now."] }, { chunks: ["Done."] });

      const result = await box.run(variant.run, "find the widget\n/handoff\ns\n\n\n\n\nanything else?\n", fake.env);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Renaming now.");
      expect(result.stdout).toContain("Done.");
      const records = box.records();
      expect(records).toHaveLength(2);
      // Both sessions can start in the same second, so their files need not sort in start order.
      const startedFrom = (events: SessionEvent[]) => events.some((e) => e.type === "started_from");
      const old = records.find((events) => !startedFrom(events))!;
      const next = records.find(startedFrom)!;
      const oldId = String(old[0]!.sessionId);
      const newId = String(next[0]!.sessionId);

      // The old record is not touched by the start: it still ends with its session_end.
      expect(old.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });

      // Same provider, model, folder and permission level.
      const oldStart = old[0] as any;
      const newStart = next[0] as any;
      expect(newStart.type).toBe("session_start");
      expect(newStart.provider).toBe(variant.provider);
      expect(newStart.model).toBe(variant.model);
      expect(newStart.cwd).toBe(oldStart.cwd);
      expect(newStart.permissionLevel).toBe("allow-edits");

      // started_from is the first event after the start, then the Handoff as the first user message.
      expect(next[1]).toMatchObject({ type: "started_from", sessionId: oldId, text: HANDOFF });
      const users = ofType(next, "user_message");
      expect(textIn(users[0].message.content)).toBe(HANDOFF);
      expect(users[0].writtenBy).toBeUndefined();
      expect(next.at(-1)).toMatchObject({ type: "session_end", reason: "user_exit" });

      // The new session's first request: system prompt, tool definitions and the Handoff text only.
      const first = fake.chat.requests[2]!.json;
      const messages = (first.messages as any[]).filter((m) => m.role !== "system");
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe("user");
      expect(textIn(messages[0].content)).toBe(HANDOFF);
      const body = JSON.stringify(first);
      expect(body).not.toContain("find the widget");
      expect(body).not.toContain("Found it.");
      expect(body).toContain("You are Quartermaster");
      expect(first.tools.length).toBeGreaterThan(0);

      // Both sessions' requests rebuild from their records and verify.
      const sent: [string, number[]][] = [[oldId, [0, 1]], [newId, [2, 3]]];
      for (const [id, received] of sent) {
        expect(ofType(id === oldId ? old : next, "request")).toHaveLength(received.length);
        for (const [n, i] of received.entries()) {
          const rebuilt = await box.run(["request", id, String(n + 1)]);
          expect(rebuilt.stderr).toContain("Verified");
          expect(sha256(rebuilt.stdout)).toBe(sha256(fake.chat.requests[i]!.bytes));
        }
      }
    });
  });
}
