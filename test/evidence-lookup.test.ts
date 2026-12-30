import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { sessionPrompts } from "../src/prompts.ts";
import { readTool } from "../src/tools/read.ts";
import { describeTools } from "../src/tools/index.ts";
import { FileOutputStore, sha256Of } from "../src/context/output-store.ts";
import { textOf } from "../src/context/preview.ts";
import { withOverrides } from "../src/eval/run.ts";
import { sessionPreviewRules } from "../src/context/session-policy.ts";
import { loadSettings } from "../src/settings.ts";
import { compactSearch, createLookup, evidencePlacement, splitTools } from "../src/lookup.ts";
import { resultSearchTool } from "../src/tools/result-search.ts";
import { localCount } from "../src/inspect.ts";


test("evidence trims annotations without changing constraints, overrides or later sessions", () => {
  const cwd = mkdtempSync(join(tmpdir(), "lean-prompts-"));
  try {
    const overrides = join(cwd, ".quartermaster", "prompts", "tools");
    mkdirSync(overrides, { recursive: true });
    writeFileSync(join(overrides, "read.md"), "Project read instructions");
    const options = { cwd, shell: "PowerShell", tools: ["read", "write"] };
    mkdirSync(join(overrides, "short"), { recursive: true });
    writeFileSync(join(overrides, "short", "grep.md"), "Project grep instructions");
    const custom = sessionPrompts({ ...options, tools: ["grep"], evidence: true });
    expect(custom.tools.grep!.layer).toBe("project");
    expect(custom.toolDescriptions.grep).toContain("Project grep instructions");
    const before = sessionPrompts(options);
    const lean = sessionPrompts({ ...options, evidence: true });
    expect(lean.toolDescriptions.read).toBe("Project read instructions");
    expect(lean.tools.write!.name).toBe("tools/evidence/write.md");
    expect(before.tools.write!.name).toBe("tools/write.md");
    const tools = [readTool({ cwd })];
    const describe = () => lean.toolDescriptions.read!;
    const original = JSON.stringify(describeTools(tools, describe));
    const compact = JSON.stringify(describeTools(tools, describe, true));
    const constraints = (json: string) => JSON.parse(json, (k, v) => k === "description" ? undefined : v);
    expect(compact.length).toBeLessThan(original.length);
    expect(constraints(compact)).toEqual(constraints(original));
    expect(JSON.stringify(describeTools(tools, describe))).toBe(original);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test("Codex retains useful hints only on short evidence prefixes and respects explicit short prompts", () => {
  const cwd = mkdtempSync(join(tmpdir(), "cache-prompts-"));
  try {
    const tools = ["shell", "memory_search", "read", "edit", "write"];
    const options = { cwd, shell: "PowerShell", tools, evidence: true };
    const prompts = join(cwd, ".quartermaster", "prompts");
    mkdirSync(prompts, { recursive: true });
    writeFileSync(join(prompts, "SYSTEM.md"), "Short prompt.");
    const small = { ...options, codexPrefixTools: [readTool({ cwd })] };
    const retained = sessionPrompts(small);
    expect(retained.compactHints).toBe(false);
    expect(retained.tools.shell!.name).toBe("tools/shell.md");
    expect(retained.tools.write!.name).toBe("tools/evidence/write.md");
    expect(retained.toolDescriptions.write).toContain("read tool");
    expect(retained.toolDescriptions.edit).toContain("read tool");
    expect(retained.toolDescriptions.read).toContain("before edit or write");
    const disabled = sessionPrompts({ ...small, tools: ["edit", "write"] });
    expect(disabled.tools.write!.name).toBe("tools/write.md");
    expect(disabled.tools.edit!.name).toBe("tools/edit.md");
    expect(sessionPrompts({ ...small, shortDescriptions: true }).tools.shell!.name).toBe("tools/short/shell.md");
    const large = sessionPrompts({ ...small, codexPrefixTools: [{ name: "extension", parameters: { description: "a".repeat(7100) } }] });
    expect(large.compactHints).toBe(true);
    expect(large.tools.shell!.name).toBe("tools/short/shell.md");
    expect(large.systemPrompt).toBe(retained.systemPrompt);
    expect(sessionPrompts(options).compactHints).toBe(true);
    expect(sessionPrompts({ ...small, evidence: false }).compactHints).toBe(false);
  } finally { rmSync(cwd, {recursive:true, force:true}); }
});

test("only new main Codex Astra Maximum compact defaults select the validated rule order", () => {
  const loaded = loadSettings();
  loaded.settings.contextPolicy = "maximum";
  loaded.settings.tools.interface = "compact";
  loaded.settings.summarisers = [];
  loaded.sources.summarisers = "default";
  const model = "gpt-6.3-astra";
  const rules = () => sessionPreviewRules(loaded, "codex", model, true);
  const list = ["evidence", "bun-test", "tsc", "git-status", "install", "collapse", "shell-preview"];
  expect(rules()).toEqual(["slice", ...list, "maximum-adaptive", "outline", "preview"]);
  expect(rules()).toEqual(sessionPreviewRules(withOverrides(loaded, { summarisers: list }), "codex", model, true));
  expect(sessionPreviewRules(withOverrides(loaded, { summarisers: [] }), "codex", model, true)).not.toContain("evidence");
  expect(sessionPreviewRules(loaded, "codex", model, false)).not.toContain("evidence");
  expect(sessionPreviewRules(loaded, "copilot", model, true)).not.toContain("evidence");
  expect(sessionPreviewRules(loaded, "codex", "gpt-5.6-luna", true)).not.toContain("evidence");
  for (const mode of ["short", "file", "default"] as const) {
    loaded.settings.tools.interface = mode;
    expect(rules()).not.toContain("evidence");
  }
  loaded.settings.tools.interface = "compact";
  loaded.settings.contextPolicy = "balanced";
  expect(rules()).not.toContain("evidence");
  loaded.settings.contextPolicy = "full";
  expect(rules()).toEqual(["cap"]);
});

test("explicit eval overrides survive Maximum defaults without mutating the loaded settings", () => {
  const loaded = loadSettings();
  const original = structuredClone(loaded.sources);
  const chosen = withOverrides(loaded, {summarisers:["evidence"], "masking.on":false});
  expect(chosen.sources.summarisers).toBe("evaluation");
  expect(chosen.sources["masking.on"]).toBe("evaluation");
  expect(loaded.sources).toEqual(original);
});

test("catalogue sharing is opt-in, respects explicit choices, and does not create a new pair", () => {
  const tools = [{ name:"result_search" },{ name:"ls" }];
  const plain = {core:[],lookup:[]};
  expect(evidencePlacement(tools,[],plain,[],false).compact).toBe(false);
  expect(evidencePlacement(tools,[],plain,[],true).compact).toBe(true);
  expect(evidencePlacement(tools,[],{...plain,core:["result_search"]},["late"],true).lists.lookup).toEqual([]);
  expect(evidencePlacement(tools,[],plain,["late"],true).lists.lookup).toEqual(["result_search"]);
  const shared = evidencePlacement(tools,[],{...plain,lookup:["ls"]},[],true);
  expect(splitTools(tools,[],shared.lists).hidden).toEqual(tools);
  expect(plain.lookup).toEqual([]);
});

test("compact help, shared lookup and direct search retrieve the same source, with hash limits", async () => {
  const dir = mkdtempSync(join(tmpdir(),"lookup-"));
  try {
    const store = new FileOutputStore(dir);
    const hash = store.put("atlas port 441\nlyra port 592").sha256;
    store.put("atlas unrelated");
    const full = describeTools([resultSearchTool({cwd:dir},()=>store)], () => "Search outputs")[0]!;
    const compact = compactSearch(full);
    const encoded = JSON.stringify({name:compact.name,description:compact.description,parameters:compact.parameters});
    expect(localCount(encoded,sha256Of(encoded))).toBeLessThan(52);
    const run = async (query:string) => textOf((await compact.execute("id",{query},undefined)).content);
    expect(await run("?")).toContain("sha256");
    const raw = await full.execute("id",{queries:["atlas","lyra"]},undefined);
    expect(await run("atlas\nlyra")).toBe(textOf(raw.content));
    const scoped = await run(JSON.stringify({queries:["atlas"],sha256:hash}));
    expect(scoped).toContain("441");
    expect(scoped).not.toContain("unrelated");
    expect(await run(JSON.stringify({sha256:hash,lines:"2"}))).toContain("lyra port 592");
    await expect(run('{"queries":["atlas"],"previous":true}')).rejects.toThrow();
    const insensitive = await run(JSON.stringify({sha256:hash,pattern:"(?i)ATLAS|LYRA"}));
    expect(insensitive).toContain("441");
    expect(insensitive).toContain("592");
    await expect(run(JSON.stringify({sha256:hash,pattern:"(?i)["}))).rejects.toThrow("Invalid pattern");
    const lookup = createLookup([{tool:full,source:"built-in"}],{toolSearch:"discover",useTool:"call"});
    const found = await lookup.tools[0]!.execute("id",{query:"result_search"},undefined);
    expect(textOf(found.content)).toContain("queries");
    const via = await lookup.tools[1]!.execute("id",{name:"result_search",arguments:{queries:["atlas","lyra"]}},undefined);
    expect(textOf(via.content)).toBe(textOf(raw.content));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
