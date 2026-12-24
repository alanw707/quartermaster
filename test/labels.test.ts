import { expect, test } from "bun:test";
import { exchange, handoffMessage, messageSource } from "../src/exchange.ts";
import type { SessionEvent } from "../src/record.ts";

/**
 * Every user message is labelled with its source (ADR-0013, ticket 11): the
 * developer, an extension, a skill, a memory recall, the Handoff a session
 * started from, or Quartermaster. The Exchange's items carry `source` and
 * `label`; the Inspector takes the same labels (`messageSource`). The tests
 * with real sessions are in extension-events, skills-session and
 * handoff-start; this one covers each source from the record events alone.
 */

let seq = 0;
const event = (type: string, fields: Record<string, unknown> = {}): SessionEvent => ({ type, seq: ++seq, time: "2026-12-10T00:00:00.000Z", ...fields }) as SessionEvent;
const user = (text: string, fields: Record<string, unknown> = {}) => event("user_message", { message: { role: "user", content: [{ type: "text", text }] }, ...fields });

test("skill reads use the catalogue at call time, including relative paths and aliases", () => {
  const path = "C:/work/skills/demo/SKILL.md";
  const call = (path: string) => event("tool_call", { name: "read", toolCallId: String(seq), arguments: { path, limit: 3 } });
  const calls = exchange([
    event("session_start", { cwd: "C:/work", skills: [] }), call(path),
    event("skills_refreshed", { skills: [{ name: "demo", path }] }),
    call("skills/demo/SKILL.md"), call("skill:demo"), call("other/SKILL.md"),
    event("skills_refreshed", { skills: [{ name: "demo", path, commandOnly: true }] }), call(path),
  ]).filter(item => item.kind === "tool_call");
  expect(calls.map(call => call.skillName)).toEqual([undefined, "demo", "demo", undefined, undefined]);
});

test("old skill reads are labelled from the session-start skill catalogue", () => {
  const path = "C:\\Users\\axwang\\.agents\\skills\\git-context-check\\SKILL.md";
  const events = [
    { type: "session_start", seq: 0, time: "now", skills: [{ name: "git-context-check", path }] },
    { type: "tool_call", seq: 1, time: "later", toolCallId: "call-1", name: "read", arguments: { path } },
  ] as any[];
  const call = exchange(events).find(item => item.kind === "tool_call");
  expect(call).toMatchObject({ name: "read", skillName: "git-context-check" });
});

test("each source of a user message: the Handoff, Quartermaster, an extension, a recall note, a skill, changed input and the developer's own", () => {
  seq = 0;
  const events = [
    event("session_start", { sessionId: "new-session" }),
    event("started_from", { sessionId: "0123456789abcdef", text: "the Handoff" }),
    user("from the extension", { by: "watcher", delivery: "nextTurn" }),
    user("the Handoff"),
    user("memories that may bear", { by: "memory", memories: [] }),
    user("PLEASE", { typed: "please", changedBy: ["shouter"] }),
    user("review this", { typed: "/review this", skill: { name: "review", source: "x", hash: "y" } }),
    user("plain words"),
    user("open tasks remain", { by: "quartermaster" }),
    user("Draft a Handoff.", { writtenBy: "quartermaster", purpose: "handoff", instruction: { source: "builtin", hash: "h" } }),
    event("lookup_added", { source: "fx", tools: ["mcp__fx__echo"] }),
  ];
  const items = exchange(events);
  const users = items.filter((i) => i.kind === "user") as any[];
  expect(users.map((u) => [u.source, u.label ?? "you"])).toEqual([
    ["extension", "watcher (extension, next turn)"],
    ["handoff", "Handoff (from session 01234567)"],
    ["memory", "memory (recall)"],
    ["developer", "you (changed by shouter)"],
    ["skill", "you (skill review)"],
    ["developer", "you"],
    ["quartermaster", "Quartermaster"],
    ["quartermaster", "Handoff requested by Quartermaster"],
  ]);
  expect(users[3]).toMatchObject({ typed: "please", changedBy: ["shouter"] });
  expect(users.at(-1).requestedBy).toBe("quartermaster");
  expect(items.at(-1)).toEqual({ time: "2026-12-10T00:00:00.000Z", kind: "lookup_added", source: "fx", tools: ["mcp__fx__echo"] });

  // The Handoff message is the first one no extension or note put there; without `started_from` there is none.
  expect(handoffMessage(events)).toEqual({ seq: 4, from: "0123456789abcdef" });
  expect(handoffMessage(events.filter((e) => e.type !== "started_from"))).toBeUndefined();
  expect(messageSource(events[3]!, undefined)).toEqual({ source: "developer" });
});
