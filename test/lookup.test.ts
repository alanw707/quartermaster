import { expect, test } from "bun:test";
import { Type } from "@mariozechner/pi-ai";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { sessionPrompts } from "../src/prompts.ts";
import { catalogueText, createLookup, searchTools, TOOL_SEARCH, USE_TOOL, type HiddenTool } from "../src/lookup.ts";

/**
 * The lookup (milestone five, ticket 02; ADR-0014) as a unit: the catalogue
 * line, the search's ranking, and `use_tool`'s checks. The sessions that use
 * it are in lookup-session.test.ts.
 */

const ran: unknown[] = [];

function tool(name: string, description: string, parameters = Type.Object({ text: Type.String() })): AgentTool<any> {
  return {
    name,
    label: name,
    description,
    parameters,
    async execute(_id, args) {
      ran.push({ name, args });
      return { content: [{ type: "text", text: `${name} ran` }], details: {} };
    },
  };
}

const hidden: HiddenTool[] = [
  { tool: tool("greet", "Greet someone by name."), source: "greet" },
  { tool: tool("stamp", "Write a timestamp into a file."), source: "stamps" },
  { tool: tool("stamp_all", "Stamp every file in a folder."), source: "stamps" },
  { tool: tool("ls", "List a folder's entries."), source: "built-in" },
];

test("the catalogue has one line per source, in order, with a tool count and the first few names", () => {
  expect(catalogueText(hidden)).toBe(["greet (1 tool): greet", "stamps (2 tools): stamp, stamp_all", "built-in (1 tool): ls"].join("\n"));
  const many = Array.from({ length: 7 }, (_, i) => ({ tool: tool(`t${i}`, "x"), source: "big" }));
  expect(catalogueText(many)).toBe("big (7 tools): t0, t1, t2, t3, t4, …");
  expect(catalogueText([])).toBe("");
});

test("the search ranks by name before description and leaves out what does not match", () => {
  expect(searchTools("stamp", hidden).map((t) => t.tool.name)).toEqual(["stamp", "stamp_all"]);
  expect(searchTools("timestamp file", hidden).map((t) => t.tool.name)).toEqual(["stamp", "stamp_all"]);
  expect(searchTools("greet", hidden).map((t) => t.tool.name)).toEqual(["greet"]);
  expect(searchTools("nothing like it", hidden)).toEqual([]);
});

test("tool_search's result has each match's name, description and schema", async () => {
  const lookup = createLookup(hidden, { toolSearch: "Search. Behind it:\n{{catalogue}}", useTool: "Use." });
  const search = lookup.tools.find((t) => t.name === TOOL_SEARCH)!;
  const result = await search.execute("call_1", { query: "greet" });
  const text = (result.content[0] as { text: string }).text;
  expect(text).toContain("greet (from greet)");
  expect(text).toContain("Greet someone by name.");
  expect(text).toContain(JSON.stringify(hidden[0]!.tool.parameters));
  const none = await search.execute("call_2", { query: "zebra" });
  expect((none.content[0] as { text: string }).text).toContain('No tool matches "zebra"');
});

test("use_tool runs the named tool with checked arguments; bad arguments or an unknown name are an error and nothing runs", async () => {
  const lookup = createLookup(hidden, { toolSearch: "Search.", useTool: "Use." });
  const use = lookup.tools.find((t) => t.name === USE_TOOL)!;
  ran.length = 0;
  const result = await use.execute("call_1", { name: "greet", arguments: { text: "Ada" } });
  expect((result.content[0] as { text: string }).text).toBe("greet ran");
  expect(ran).toEqual([{ name: "greet", args: { text: "Ada" } }]);

  ran.length = 0;
  await expect(use.execute("call_2", { name: "greet", arguments: { text: { not: "a string" } } })).rejects.toThrow(/greet/);
  await expect(use.execute("call_3", { name: "missing", arguments: {} })).rejects.toThrow(/no tool named "missing"/);
  expect(ran).toEqual([]);
});

test("inner() names the call use_tool makes, its arguments checked, without changing the call's own arguments", () => {
  const lookup = createLookup(hidden, { toolSearch: "Search.", useTool: "Use." });
  const args = { name: "greet", arguments: { text: "Ada" } };
  expect(lookup.inner(args)).toEqual({ name: "greet", arguments: { text: "Ada" } });
  expect(() => lookup.inner({ name: "greet", arguments: {} })).toThrow(/greet/);
  expect(() => lookup.inner({ name: "nope", arguments: {} })).toThrow(/no tool named/);
});

test("sessionPrompts fills tool_search's {{catalogue}} from the hidden tools, once", () => {
  const prompts = sessionPrompts({ cwd: process.cwd(), shell: "PowerShell", tools: ["read", TOOL_SEARCH, USE_TOOL], catalogue: catalogueText(hidden) });
  expect(prompts.toolDescriptions[TOOL_SEARCH]).toContain(catalogueText(hidden));
  expect(prompts.toolDescriptions[TOOL_SEARCH]).not.toContain("{{catalogue}}");
  expect(prompts.notices).toEqual([]);
  const lookup = createLookup(hidden, { toolSearch: prompts.toolDescriptions[TOOL_SEARCH]!, useTool: prompts.toolDescriptions[USE_TOOL]! });
  expect(lookup.tools.map((t) => t.name)).toEqual([TOOL_SEARCH, USE_TOOL]);
  expect(lookup.tools[0]!.description).toBe(prompts.toolDescriptions[TOOL_SEARCH]!);
});

test("a late source is listed by the first search only: its tools join the lookup, and one that fails says why (ticket 08)", async () => {
  expect(catalogueText(hidden.slice(0, 1), ["fx"])).toBe("greet (1 tool): greet\nfx (tools not listed yet: a search lists them)");
  let listed = 0;
  const added: [string, string[]][] = [];
  const lookup = createLookup(hidden.slice(0, 1), { toolSearch: "search", useTool: "use" }, {
    sources: [
      { name: "fx", list: async () => (listed++, [{ tool: tool("mcp__fx__echo", "Echo the text."), source: "fx" }]) },
      {
        name: "broken",
        list: async () => {
          throw new Error("it would not start");
        },
      },
    ],
    added: (source, tools) => added.push([source, tools.map((entry) => entry.tool.name)]),
  });
  // Before any search, the late source's tool is not behind the lookup.
  expect(() => lookup.inner({ name: "mcp__fx__echo", arguments: { text: "a" } })).toThrow(/no tool named/);
  const [search, use] = lookup.tools as [AgentTool<any>, AgentTool<any>];
  const first = (await search.execute("s1", { query: "echo" })).content[0] as { text: string };
  expect(first.text).toContain("mcp__fx__echo (from fx)");
  expect(first.text).toContain("The tools of broken could not be listed: it would not start");
  await search.execute("s2", { query: "echo" });
  expect(listed).toBe(1);
  expect(added).toEqual([["fx", ["mcp__fx__echo"]]]);
  expect(((await use.execute("u1", { name: "mcp__fx__echo", arguments: { text: "a" } })).content[0] as { text: string }).text).toBe("mcp__fx__echo ran");
});
