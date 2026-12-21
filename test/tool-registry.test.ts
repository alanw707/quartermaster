/** The tool registry (tools/registry.ts): the families' on-rules, and one list sent in order or restored by name. */
import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "../src/settings.ts";
import { arrange, familiesOn, familySpecs, restoredTools, sentTools, withDefinition, type FamilyContext } from "../src/tools/registry.ts";

const tool = (name: string) => ({ name, label: name, description: `${name}!`, parameters: {} as any, execute: async () => ({ content: [], details: {} }) });

function context(over: Partial<FamilyContext> = {}): FamilyContext {
  return {
    recorded: undefined,
    settings: structuredClone(DEFAULT_SETTINGS),
    worker: false,
    chief: false,
    carriesWorkflow: false,
    memoryExists: () => false,
    hasTypeScript: () => false,
    hasWorkflows: () => false,
    browserWanted: () => false,
    canSearch: () => false,
    isCodeTool: (name) => name === "definition",
    ...over,
  };
}

describe("familiesOn", () => {
  test("a new session's families follow its settings and folder", () => {
    const on = familiesOn(context({ hasTypeScript: () => true, hasWorkflows: () => true, browserWanted: () => true, canSearch: () => true, memoryExists: () => true }));
    expect(on).toEqual({ memory: true, jobs: true, resultSearch: DEFAULT_SETTINGS.tools.result_search, code: true, browser: true, web: true, delegate: true, stageDone: true, compact: false });
  });

  test("a worker never has delegate or stage_done", () => {
    const on = familiesOn(context({ worker: true, chief: true, hasWorkflows: () => true }));
    expect(on.delegate).toBe(false);
    expect(on.stageDone).toBe(false);
  });

  test("a continued session has a family exactly when its record has its tools, whatever its folder says now", () => {
    const asked: string[] = [];
    const probe = (name: string) => () => { asked.push(name); return true; };
    const recorded = { tools: [{ name: "definition" }, { name: "stage_done" }, { name: "edit", parameters: { properties: { range: {} } } }] };
    const on = familiesOn(context({ recorded, memoryExists: probe("memory"), hasTypeScript: probe("ts"), hasWorkflows: probe("workflows"), browserWanted: probe("browser"), canSearch: probe("search") }));
    expect(on).toEqual({ memory: true, jobs: false, resultSearch: true, code: true, browser: false, web: false, delegate: false, stageDone: true, compact: true });
    expect(asked).toEqual([]);
  });
});

describe("the tool list", () => {
  const specs = [
    ...familySpecs("delegate", [tool("delegate")], (t) => t),
    ...familySpecs("extension", [tool("stamp"), tool("greet")], (t) => t, { enabled: (t) => t.name === "stamp" }),
    ...familySpecs("builtin", [tool("read"), tool("ls")], (t, { definition }) => (definition ? withDefinition(t, definition) : t)),
    ...familySpecs("code", [tool("definition")], (t) => t, { wrap: (t) => ({ ...t, label: "wrapped" }) }),
  ];

  test("a new session sends the specs that are on, by family then order, wrapped", () => {
    expect(arrange(specs).map((s) => s.name)).toEqual(["read", "ls", "stamp", "greet", "definition", "delegate"]);
    const sent = sentTools(specs);
    expect(sent.map((t) => t.name)).toEqual(["read", "ls", "stamp", "definition", "delegate"]);
    expect(sent.find((t) => t.name === "definition")!.label).toBe("wrapped");
  });

  test("a continued session's tools are found by name in the record's order, with its definitions; an unknown name is refused", () => {
    const restored = restoredTools([{ name: "definition", description: "d", parameters: {} }, { name: "read", description: "recorded", parameters: { x: 1 } }], specs, (name) => { throw new Error(name); });
    expect(restored.map((t) => [t.name, t.label])).toEqual([["definition", "wrapped"], ["read", "read"]]);
    expect(restored[1]!.description).toBe("recorded");
    expect(() => restoredTools([{ name: "gone", description: "", parameters: {} }], specs, (name) => { throw new Error(`no ${name}`); })).toThrow("no gone");
  });
});
