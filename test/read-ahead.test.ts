import { expect, test } from "bun:test";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type AssistantMessage } from "@mariozechner/pi-ai";
import { ReadAhead } from "../src/tools/read-ahead.ts";

// Read-ahead (tools/read-ahead.ts): once the loop lets the first of a run of pure calls through, the next ones in
// the same reply start at once, and the loop's own call of each takes the result under way. A call that is not
// pure ends the run; nothing is read ahead while it is off or for a call that would be asked about.

const started: string[] = [];
const gates = new Map<string, PromiseWithResolvers<void>>();

function tool(name: string): AgentTool<any> {
  return {
    name,
    label: name,
    description: name,
    parameters: Type.Object({ path: Type.String() }),
    async execute(id) {
      started.push(id);
      const gate = Promise.withResolvers<void>();
      gates.set(id, gate);
      await gate.promise;
      return { content: [{ type: "text", text: `${name} ${id}` }], details: {} };
    },
  };
}

const message = (...calls: [string, string][]): AssistantMessage =>
  ({ role: "assistant", content: calls.map(([id, name]) => ({ type: "toolCall", id, name, arguments: { path: "a" } })) }) as unknown as AssistantMessage;

test("the pure calls after an allowed one start at once, and each is then taken from what is under way", async () => {
  started.length = 0;
  const ahead = new ReadAhead(() => tools, () => true);
  const tools = ["read", "grep", "write"].map((name) => ahead.wrap(tool(name)));
  const [read, grep] = tools;
  const reply = message(["c1", "read"], ["c2", "grep"], ["c3", "read"], ["c4", "write"], ["c5", "read"]);
  ahead.allowed(reply, "c1");
  // The loop runs c1 itself; c2 and c3 run ahead; the write and what follows it wait for their turn.
  const first = read!.execute("c1", { path: "a" });
  await Bun.sleep(0);
  expect(started.sort()).toEqual(["c1", "c2", "c3"]);
  for (const id of ["c1", "c2", "c3"]) gates.get(id)!.resolve();
  expect((await first).content).toEqual([{ type: "text", text: "read c1" }]);
  ahead.allowed(reply, "c2");
  expect((await grep!.execute("c2", { path: "a" })).content).toEqual([{ type: "text", text: "grep c2" }]);
  expect((await read!.execute("c3", { path: "a" })).content).toEqual([{ type: "text", text: "read c3" }]);
  // Each ran once.
  expect(started.filter((id) => id === "c2")).toHaveLength(1);
  expect(started).not.toContain("c4");
  expect(started).not.toContain("c5");
});

test("nothing runs ahead while it is off, after a call that is not pure, or for a call that would be asked about", async () => {
  started.length = 0;
  let on = false;
  const ahead = new ReadAhead(() => tools, (name) => name !== "grep", () => on);
  const tools = ["read", "grep", "shell"].map((name) => ahead.wrap(tool(name)));
  ahead.allowed(message(["d1", "read"], ["d2", "read"]), "d1");
  ahead.allowed(message(["e1", "shell"], ["e2", "read"]), "e1");
  on = true;
  ahead.allowed(message(["f1", "read"], ["f2", "grep"], ["f3", "read"]), "f1");
  await Bun.sleep(0);
  expect(started).toEqual([]);
  // A file read is pure; a file write is not.
  expect(ReadAhead.pure("file", { op: "read" })).toBe(true);
  expect(ReadAhead.pure("file", { op: "write" })).toBe(false);
  expect(ReadAhead.pure("browser", { action: "snapshot" })).toBe(false);
});
