/** A turn's agent events as record events and runner events (turn-recorder.ts), in order, without a session. */
import { expect, test } from "bun:test";
import type { RunnerEvent } from "../src/events.ts";
import { SeenFiles } from "../src/checkpoints/seen.ts";
import { TurnRecorder, type TurnPhase, type TurnRecorderContext } from "../src/turn-recorder.ts";

function recorder(over: Partial<TurnRecorderContext> = {}) {
  const log: string[] = [];
  const appended: { type: string; fields: any }[] = [];
  const phases: TurnPhase[] = [];
  let reply: AbortController | undefined;
  const ctx: TurnRecorderContext = {
    record: { append: (type: string, fields: any) => { appended.push({ type, fields }); log.push(`record ${type}`); return { seq: appended.length }; } } as never,
    emit: (event: RunnerEvent) => log.push(`emit ${event.type}`),
    cwd: process.cwd(),
    toolOutputCap: 1000,
    turn: () => 3,
    skills: () => [],
    compact: undefined,
    seen: new SeenFiles(),
    shellScan: undefined,
    code: undefined,
    setPhase: (phase) => phases.push(phase),
    startStep: () => log.push("step"),
    observe: (message) => log.push(`observe ${message.role}`),
    developerMessage: () => log.push("developer"),
    takeReply: () => { const taken = reply; reply = undefined; return taken; },
    userStopped: () => false,
    replyRecorded: () => log.push("settled"),
    ...over,
  };
  return { r: new TurnRecorder(ctx), log, appended, phases, steer: () => { reply = new AbortController(); reply.abort(); } };
}

const assistant = (stopReason: string, text = "Hi.") => ({ role: "assistant", content: [{ type: "text", text }], stopReason, usage: { totalTokens: 1 } }) as never;

test("a reply is streamed, recorded with its thinking time and told, and the prompts carry their fields in order", () => {
  const { r, log, appended } = recorder();
  const turn = new AbortController();
  r.begin([{ by: "memory" }, { typed: "hi" }], turn.signal);
  r.handle({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "note" }] } } as never);
  r.handle({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "hi" }] } } as never);
  r.handle({ type: "message_update", assistantMessageEvent: { type: "thinking_start" } } as never);
  r.handle({ type: "message_update", assistantMessageEvent: { type: "thinking_end" } } as never);
  r.handle({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Hi" } } as never);
  expect(r.streaming).toBe("Hi");
  r.handle({ type: "message_end", message: assistant("stop") } as never);
  expect(r.streaming).toBe("");
  expect(r.ok).toBe(true);
  expect(appended.map((a) => a.type)).toEqual(["user_message", "user_message", "assistant_message"]);
  expect(appended[0]!.fields.by).toBe("memory");
  expect(appended[1]!.fields.typed).toBe("hi");
  expect(typeof appended[2]!.fields.thinkingMs).toBe("number");
  expect(log).toEqual([
    "observe user", "record user_message", "observe user", "record user_message",
    "emit thinking_start", "emit thinking_end", "emit text_delta", "observe assistant", "record assistant_message", "settled",
  ]);
});

test("a steered reply is recorded as steered and the turn goes on; an error fails the turn", () => {
  const { r, appended, steer } = recorder();
  r.begin([], new AbortController().signal);
  steer();
  r.handle({ type: "message_end", message: assistant("aborted") } as never);
  expect(r.redirected).toBe(true);
  expect(appended[0]!.fields.interruption).toBe("steered");
  r.handle({ type: "message_end", message: assistant("error") } as never);
  expect(r.redirected).toBe(false);
  expect(r.ok).toBe(false);
});

test("a queued message is recorded as delivered when the loop sends it, and a tool's change is recorded before its result", () => {
  const { r, log, appended, phases } = recorder();
  r.begin([], new AbortController().signal);
  const [message] = r.deliver([{ text: "also this", kind: "steer", id: "q1" } as never]);
  r.handle({ type: "message_end", message } as never);
  expect(appended[0]).toMatchObject({ type: "user_message", fields: { delivery: "steer" } });
  expect(log).toContain("developer");
  r.handle({ type: "tool_execution_start", toolCallId: "c1", toolName: "ls", args: {} } as never);
  r.handle({ type: "tool_execution_end", toolCallId: "c1" } as never);
  r.handle({ type: "message_end", message: { role: "toolResult", toolCallId: "c1", toolName: "ls", content: [{ type: "text", text: "x" }], isError: false,
    details: { change: { path: "a.txt", kind: "created" } } } } as never);
  expect(appended.slice(1).map((a) => a.type)).toEqual(["tool_call", "file_changed", "tool_result"]);
  expect(appended[2]!.fields.logicalTurn).toBe(3);
  expect(r.changedFiles).toBe(true);
  expect(phases).toEqual([{ during: "tool", toolCallId: "c1" }, { during: "reply" }]);
  r.end();
  expect(r.streaming).toBe("");
});
