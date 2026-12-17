import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describeTools } from "../src/tools/index.ts";
import { FileOutputStore, sha256Of } from "../src/context/output-store.ts";
import { textOf } from "../src/context/preview.ts";
import { withOverrides } from "../src/eval/run.ts";
import { loadSettings } from "../src/settings.ts";
import { compactSearch, createLookup, evidencePlacement, splitTools } from "../src/lookup.ts";
import { resultSearchTool } from "../src/tools/result-search.ts";
import { localCount } from "../src/inspect.ts";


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
    const lookup = createLookup([{tool:full,source:"built-in"}],{toolSearch:"discover",useTool:"call"});
    const found = await lookup.tools[0]!.execute("id",{query:"result_search"},undefined);
    expect(textOf(found.content)).toContain("queries");
    const via = await lookup.tools[1]!.execute("id",{name:"result_search",arguments:{queries:["atlas","lyra"]}},undefined);
    expect(textOf(via.content)).toBe(textOf(raw.content));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
