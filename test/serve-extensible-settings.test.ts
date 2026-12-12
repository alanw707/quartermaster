import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MemoryIndex } from "../src/memory/index.ts";
import { loadSettings } from "../src/settings.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Settings' tabs of milestone five (ticket 11) over HTTP: Extensions, Skills,
 * MCP and Memory. Each shows where every item comes from; each switch writes
 * the list a hand edit would (`extensions.off`, `skills.off`, `mcp.off`,
 * `tools.core`) into the user's or the project's `config.json`; memory edits
 * change the files and the index follows; a delete goes to `memory/.deleted/`.
 */

const FIXTURES = join(import.meta.dir, "fixtures");

let box: Sandbox;
let core: Served | undefined;

beforeEach(() => {
  box = sandbox();
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  box.cleanup();
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const userConfig = () => join(box.home, "config.json");
const projectConfig = () => join(box.work, ".quartermaster", "config.json");
const q = (cwd: string) => `?cwd=${encodeURIComponent(cwd)}`;
const post = (path: string, body: unknown) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const postJson = async (path: string, body: unknown) => {
  const response = await post(path, body);
  expect(response.status).toBe(200);
  return (await response.json()) as any;
};
/** The text a hand edit would leave: the JSON, 2-space, with a final newline. */
const handEdit = (json: unknown) => JSON.stringify(json, null, 2) + "\n";

test("Extensions: each extension with its layer, on or off, its tools (core or lookup) and commands; the switches write extensions.off and tools.core", async () => {
  cpSync(join(FIXTURES, "extensions", "settings", "tally.ts"), join(box.home, "extensions", "tally.ts"));
  cpSync(join(FIXTURES, "extensions", "user", "greet.ts"), join(box.work, ".quartermaster", "extensions", "greet.ts"));
  write(userConfig(), JSON.stringify({ model: "m1" }));
  core = await serve(box);

  const view = await core.json(`/api/settings/extensions${q(box.work)}`);
  expect(view.extensions.map((e: any) => [e.name, e.layer, e.on])).toEqual([
    ["example", "builtin", false],
    ["retro", "builtin", true],
    ["tasks", "builtin", true],
    ["tally", "user", true],
    ["greet", "project", true],
  ]);
  expect(view.off).toEqual({ value: ["example"], source: "default" });
  const tally = view.extensions.find((e: any) => e.name === "tally");
  expect(tally.path).toBe(join(box.home, "extensions", "tally.ts"));
  expect(tally.tools.map((t: any) => [t.name, t.core, t.readOnly, t.source])).toEqual([
    ["tally_count", false, true, "tally"],
    ["tally_reset", false, false, "tally"],
  ]);
  expect(tally.commands).toEqual([{ name: "tally", description: "Show the tally", argument: "[name]" }]);
  // An extension that is off still shows what it would add.
  expect(view.extensions[0].tools.length + view.extensions[0].commands.length).toBeGreaterThan(0);

  // Off in the user's file: the default's "example" stays off, as the list replaces the default whole.
  let switched = await postJson("/api/settings/list", { key: "extensions.off", name: "tally", included: true, layer: "user", cwd: box.work });
  expect(switched).toMatchObject({ key: "extensions.off", value: ["example", "tally"], source: "user" });
  expect(readFileSync(userConfig(), "utf8")).toBe(handEdit({ model: "m1", extensions: { off: ["example", "tally"] } }));
  expect((await core.json(`/api/settings/extensions${q(box.work)}`)).extensions.find((e: any) => e.name === "tally").on).toBe(false);

  // Back on: the name leaves the list, the rest kept.
  await postJson("/api/settings/list", { key: "extensions.off", name: "tally", included: false, layer: "user", cwd: box.work });
  expect(readFileSync(userConfig(), "utf8")).toBe(handEdit({ model: "m1", extensions: { off: ["example"] } }));

  // A tool sent in full, in the project's file.
  switched = await postJson("/api/settings/list", { key: "tools.core", name: "tally_count", included: true, layer: "project", cwd: box.work });
  expect(switched).toMatchObject({ value: ["tasks", "tally_count"], source: "project" });
  expect(readFileSync(projectConfig(), "utf8")).toBe(handEdit({ tools: { core: ["tasks", "tally_count"] } }));
  const after = await core.json(`/api/settings/extensions${q(box.work)}`);
  expect(after.extensions.find((e: any) => e.name === "tally").tools.map((t: any) => t.core)).toEqual([true, false]);
  expect(after.core).toMatchObject({ value: ["tasks", "tally_count"], source: "project", project: ["tasks", "tally_count"] });

  // What the switch wrote is what the engine reads.
  expect(loadSettings(box.work).settings.tools.core).toEqual(["tasks", "tally_count"]);

  // A user change the project's list replaces is written, and said to have no effect there.
  const shadowed = await postJson("/api/settings/list", { key: "tools.core", name: "tally_reset", included: true, layer: "user", cwd: box.work });
  expect(shadowed.notice).toContain("The project's tools.core replaces yours");
  expect(JSON.parse(readFileSync(userConfig(), "utf8")).tools).toEqual({ core: ["tasks", "tally_reset"] });

  // Refused: an unknown list, a project write without a folder.
  expect((await post("/api/settings/list", { key: "provider", name: "x", included: true, layer: "user" })).status).toBe(400);
  expect((await post("/api/settings/list", { key: "skills.off", name: "x", included: true, layer: "project" })).status).toBe(400);
}, 30_000);

test("Extensions: one that throws while loading is shown with its error, and hides no other", async () => {
  cpSync(join(FIXTURES, "extensions", "settings", "tally.ts"), join(box.home, "extensions", "tally.ts"));
  write(join(box.home, "extensions", "broken.ts"), "export default function () { throw new Error('no thanks'); }\n");
  core = await serve(box);
  const view = await core.json(`/api/settings/extensions${q(box.work)}`);
  const broken = view.extensions.find((e: any) => e.name === "broken");
  expect(broken.error).toContain("no thanks");
  expect(view.extensions.find((e: any) => e.name === "tally").tools).toHaveLength(2);
});

test("Skills: each skill with its layer, description, path and command-only; the switch writes skills.off, and the next session leaves the skill out", async () => {
  cpSync(join(FIXTURES, "skills", "project-agents"), join(box.work, ".agents", "skills"), { recursive: true });
  cpSync(join(FIXTURES, "skills", "user-quartermaster"), join(box.home, "skills"), { recursive: true });
  core = await serve(box);

  const view = await core.json(`/api/settings/skills${q(box.work)}`);
  expect(view.skills.length).toBeGreaterThan(1);
  for (const skill of view.skills) {
    expect(skill.on).toBe(true);
    expect(["user", "project"]).toContain(skill.layer);
    expect(existsSync(skill.path)).toBe(true);
    expect(typeof skill.description).toBe("string");
    expect(typeof skill.commandOnly).toBe("boolean");
  }
  const listed = view.skills.find((s: any) => !s.commandOnly);
  let preview = await core.json(`/api/prompts/preview${q(box.work)}`);
  expect(preview.systemPrompt).toContain(`- ${listed.name}: `);

  const switched = await postJson("/api/settings/list", { key: "skills.off", name: listed.name, included: true, layer: "project", cwd: box.work });
  expect(switched).toMatchObject({ value: [listed.name], source: "project" });
  expect(readFileSync(projectConfig(), "utf8")).toBe(handEdit({ skills: { off: [listed.name] } }));
  const after = await core.json(`/api/settings/skills${q(box.work)}`);
  expect(after.skills.find((s: any) => s.name === listed.name).on).toBe(false);
  preview = await core.json(`/api/prompts/preview${q(box.work)}`);
  expect(preview.systemPrompt).not.toContain(`- ${listed.name}: `);
  expect(preview.skills.map((s: any) => s.name)).not.toContain(listed.name);
});

test("MCP: each server with its file, transport and catalogue; Refresh builds the catalogue, a changed config makes it stale; the switch writes mcp.off", async () => {
  const log = join(box.home, "..", "fx-starts.log");
  const entry = { command: process.execPath, args: [join(FIXTURES, "mcp", "stdio-server.ts")], env: { MCP_FIXTURE_LOG: log } };
  write(join(box.home, "mcp.json"), JSON.stringify({ mcpServers: { fx: entry } }));
  write(join(box.work, ".quartermaster", "mcp.json"), JSON.stringify({ mcpServers: { nowhere: { command: join(box.work, "missing.exe") } } }));
  core = await serve(box);

  let view = await core.json(`/api/settings/mcp${q(box.work)}`);
  expect(view.servers.map((s: any) => [s.name, s.layer, s.transport.kind, s.on, s.catalogue])).toEqual([
    ["fx", "user", "stdio", true, null],
    ["nowhere", "project", "stdio", true, null],
  ]);
  expect(view.servers[0].file).toBe(join(box.home, "mcp.json"));
  expect(view.servers[0].transport.command).toContain("stdio-server.ts");

  // Refresh one: the server starts once, its catalogue is built.
  const before = Date.now();
  const one = await postJson("/api/settings/mcp/refresh", { cwd: box.work, name: "fx" });
  expect(one.results).toEqual([{ name: "fx", ok: true }]);
  const fx = one.view.servers.find((s: any) => s.name === "fx");
  expect(fx.catalogue).toMatchObject({ tools: 2, names: ["echo", "note"], stale: false });
  expect(Date.parse(fx.catalogue.builtAt)).toBeGreaterThanOrEqual(before - 1000);
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);

  // Refresh all: the broken one says why, the good one starts again.
  const all = await postJson("/api/settings/mcp/refresh", { cwd: box.work });
  expect(all.results.find((r: any) => r.name === "fx")).toEqual({ name: "fx", ok: true });
  const failed = all.results.find((r: any) => r.name === "nowhere");
  expect(failed.ok).toBe(false);
  expect(failed.error).toContain("nowhere");

  // A config changed since the catalogue was built: stale.
  write(join(box.home, "mcp.json"), JSON.stringify({ mcpServers: { fx: { ...entry, args: [...entry.args, "--again"] } } }));
  view = await core.json(`/api/settings/mcp${q(box.work)}`);
  expect(view.servers.find((s: any) => s.name === "fx").catalogue.stale).toBe(true);

  // Off: written to the user's file; Refresh-all leaves it alone.
  await postJson("/api/settings/list", { key: "mcp.off", name: "nowhere", included: true, layer: "user", cwd: box.work });
  expect(readFileSync(userConfig(), "utf8")).toBe(handEdit({ mcp: { off: ["nowhere"] } }));
  view = await core.json(`/api/settings/mcp${q(box.work)}`);
  expect(view.servers.find((s: any) => s.name === "nowhere").on).toBe(false);
  const again = await postJson("/api/settings/mcp/refresh", { cwd: box.work });
  expect(again.results.map((r: any) => r.name)).toEqual(["fx"]);

  expect((await post("/api/settings/mcp/refresh", { cwd: box.work, name: "nope" })).status).toBe(404);
}, 60_000);

test("Memory: listed by layer and type, searched; edit, pin, supersede and delete change the files, and the index follows", async () => {
  const userDir = join(box.home, "memory");
  const projectDir = join(box.work, ".quartermaster", "memory");
  cpSync(join(FIXTURES, "memory", "user"), userDir, { recursive: true });
  cpSync(join(FIXTURES, "memory", "project"), projectDir, { recursive: true });
  core = await serve(box);

  const view = await core.json(`/api/memory${q(box.work)}`);
  const bun = view.memories.find((m: any) => m.id === "prefers-bun-for-scripts-and-tests-3f1a2b");
  expect(bun).toMatchObject({ layer: "user", type: "user", pinned: false, tags: ["bun", "tooling"], created: "2026-11-02" });
  expect(bun.body).toContain("bun test");
  expect(view.memories.filter((m: any) => m.layer === "project").length).toBe(4);
  // The project's come first.
  expect(view.memories[0].layer).toBe("project");
  // A file whose frontmatter cannot be used is listed as a problem, not hidden.
  expect(view.problems.map((p: any) => p.path)).toContain(join(userDir, "opinion-with-a-bad-type-999999.md"));

  const searched = await core.json(`/api/memory${q(box.work)}&q=${encodeURIComponent("bun scripts")}`);
  expect(searched.matches[0]).toMatchObject({ id: bun.id, layer: "user" });

  // Edit: the body changes on disk, other fields are kept, and search finds the new word.
  const edited = await postJson("/api/memory/edit", { layer: "user", id: bun.id, cwd: box.work, changes: { body: "Run scripts with bun; zanzibar is the test word." } });
  expect(edited).toMatchObject({ id: bun.id, tags: ["bun", "tooling"], created: "2026-11-02", body: "Run scripts with bun; zanzibar is the test word." });
  const file = join(userDir, `${bun.id}.md`);
  // An edit of what it says is the developer's: approved and verified that day, the core's local day (milestone thirteen).
  const day = edited.verified;
  expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(edited.approved).toBe(day);
  expect(readFileSync(file, "utf8")).toBe(
    `---\ndescription: Prefers Bun over Node for scripts and tests\ntype: user\ntags: [bun, tooling]\ncreated: 2026-11-02\napproved: ${day}\nverified: ${day}\n---\nRun scripts with bun; zanzibar is the test word.\n`,
  );
  expect((await core.json(`/api/memory${q(box.work)}&q=zanzibar`)).matches.map((m: any) => m.id)).toEqual([bun.id]);

  // Pin and unpin.
  await postJson("/api/memory/edit", { layer: "user", id: bun.id, cwd: box.work, changes: { pinned: true } });
  expect(readFileSync(file, "utf8")).toContain("\npinned: true\n");
  const index = new MemoryIndex(box.home);
  try {
    expect(index.listed(box.work).find((d) => d.id === bun.id)?.pinned).toBe(true);
  } finally {
    index.close();
  }
  await postJson("/api/memory/edit", { layer: "user", id: bun.id, cwd: box.work, changes: { pinned: false } });
  expect(readFileSync(file, "utf8")).not.toContain("pinned");

  // Supersede: a new file beside the old; the old one names it and leaves search.
  const superseded = await postJson("/api/memory/supersede", {
    layer: "user",
    id: bun.id,
    cwd: box.work,
    changes: { description: "Prefers Bun for every script", body: "Use bun for scripts, tests and installs; quokka." },
  });
  expect(superseded.old.supersededBy).toBe(superseded.memory.id);
  expect(superseded.memory).toMatchObject({ layer: "user", description: "Prefers Bun for every script", tags: ["bun", "tooling"] });
  expect(existsSync(file)).toBe(true);
  expect((await core.json(`/api/memory${q(box.work)}&q=zanzibar`)).matches).toEqual([]);
  expect((await core.json(`/api/memory${q(box.work)}&q=quokka`)).matches.map((m: any) => m.id)).toEqual([superseded.memory.id]);
  // Superseding twice is refused.
  expect((await post("/api/memory/supersede", { layer: "user", id: bun.id, cwd: box.work, changes: { description: "x" } })).status).toBe(409);

  // Delete: into the bin folder, never removed; out of the list and the index.
  const deleted = await postJson("/api/memory/delete", { layer: "user", id: superseded.memory.id, cwd: box.work });
  expect(deleted.movedTo).toBe(join(userDir, ".deleted", `${superseded.memory.id}.md`));
  expect(existsSync(deleted.movedTo)).toBe(true);
  expect(existsSync(join(userDir, `${superseded.memory.id}.md`))).toBe(false);
  expect((await core.json(`/api/memory${q(box.work)}`)).memories.map((m: any) => m.id)).not.toContain(superseded.memory.id);
  expect((await core.json(`/api/memory${q(box.work)}&q=quokka`)).matches).toEqual([]);

  // Refused: no such memory, a bad type, an id that is a path.
  expect((await post("/api/memory/edit", { layer: "user", id: "nope", cwd: box.work, changes: {} })).status).toBe(404);
  expect((await post("/api/memory/edit", { layer: "project", id: view.memories[0].id, cwd: box.work, changes: { type: "opinion" } })).status).toBe(400);
  expect((await post("/api/memory/delete", { layer: "user", id: "../config", cwd: box.work })).status).toBe(400);
}, 60_000);
