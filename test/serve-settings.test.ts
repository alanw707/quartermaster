import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configHash } from "../src/mcp/config.ts";
import { BUILTIN_PROMPTS } from "../src/prompts.ts";
import { openCommand } from "../src/serve/settings-api.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served, setPermissionLevel } from "./harness.ts";

/**
 * The Settings screen's routes (milestone four, ticket 12) over HTTP: config
 * read with sources and written one key at one layer, the prompt preview
 * (held equal to a real first request byte for byte), copying a built-in
 * prompt file, the "always allow" rules listed and removed, and opening a
 * file Settings shows. Run against `qm serve` in a temporary `QM_HOME` and
 * project folder.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

let box: Sandbox;
let fake: FakeProvider;
let core: Served;

beforeEach(async () => {
  box = sandbox();
  fake = startFakeProvider();
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  await fake.stop();
  box.cleanup();
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const userConfig = () => join(box.home, "config.json");
const projectConfig = () => join(box.work, ".quartermaster", "config.json");
const q = (cwd: string) => `?cwd=${encodeURIComponent(cwd)}`;
const send = (path: string, method: string, body: unknown) =>
  core.api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const setting = (view: any, key: string) => view.settings.find((s: any) => s.key === key);

test("the config read gives every setting's value in effect and its source, read afresh each time", async () => {
  write(userConfig(), JSON.stringify({ shell: "powershell", handoff: { autoContinue: false } }));
  write(projectConfig(), JSON.stringify({ handoff: { autoContinueLimit: 5 }, tools: { ls: false } }));
  core = await serve(box);

  const userOnly = await core.json("/api/config");
  expect(userOnly.files.project).toBeUndefined();
  expect(setting(userOnly, "tools.ls")).toMatchObject({ value: true, source: "default" });
  expect(setting(userOnly, "handoff.autoContinue")).toMatchObject({ value: false, source: "user", layers: { default: true, user: false } });

  const view = await core.json(`/api/config${q(box.work)}`);
  expect(view.files).toEqual({ user: userConfig(), project: projectConfig() });
  expect(view.exists).toEqual({ user: true, project: true });
  expect(view.settings.map((s: any) => s.key)).toContain("search.gitignore");
  expect(setting(view, "tools.ls")).toMatchObject({ value: false, source: "project", layers: { default: true, project: false } });
  expect(setting(view, "handoff.autoContinueLimit")).toMatchObject({ value: 5, source: "project" });
  expect(setting(view, "shell")).toMatchObject({ value: "powershell", source: "user", input: { kind: "choice", choices: ["powershell", "bash"] } });
  expect(setting(view, "provider").input.choices[0]).toBeNull();
  expect(setting(view, "warnings.turnCost").input).toEqual({ kind: "json" });

  // A hand edit shows on the next read: nothing is cached.
  write(projectConfig(), JSON.stringify({ tools: { ls: true }, shell: "powershell" }));
  const again = await core.json(`/api/config${q(box.work)}`);
  expect(setting(again, "tools.ls")).toMatchObject({ value: true, source: "project" });
  expect(setting(again, "shell").source).toBe("project");
  expect(setting(again, "handoff.autoContinueLimit").source).toBe("default");

  // A broken file is named.
  write(userConfig(), "{ nope");
  const broken = await core.api(`/api/config${q(box.work)}`);
  expect(broken.status).toBe(400);
  expect(await broken.json()).toMatchObject({ file: userConfig() });

  // A folder that is not one is refused.
  expect((await core.api(`/api/config${q(join(box.work, "missing"))}`)).status).toBe(400);
});

test("a write sets one key at one layer, keeps the file's other keys in 2-space JSON, and refuses a wrong value with the reason", async () => {
  write(userConfig(), JSON.stringify({ zebra: 1, handoff: { contextShare: 0.7 }, model: "m1" }));
  core = await serve(box);

  // The user's file: the new key goes in a new section, the rest kept in their order, unknown ones too.
  let response = await send("/api/config", "POST", { key: "handoff.autoContinue", layer: "user", value: false });
  expect(response.status).toBe(200);
  expect(readFileSync(userConfig(), "utf8")).toBe(
    JSON.stringify({ zebra: 1, handoff: { contextShare: 0.7, autoContinue: false }, model: "m1" }, null, 2) + "\n",
  );
  expect(setting(await response.json(), "handoff.autoContinue")).toMatchObject({ value: false, source: "user" });

  // The project's file is made, with its folder.
  expect(existsSync(projectConfig())).toBe(false);
  response = await send("/api/config", "POST", { key: "shell", layer: "project", cwd: box.work, value: "powershell" });
  expect(response.status).toBe(200);
  expect(readFileSync(projectConfig(), "utf8")).toBe('{\n  "shell": "powershell"\n}\n');
  expect(setting(await response.json(), "shell")).toMatchObject({ source: "project" });

  // A value of the wrong kind is refused with the reason, and nothing is written.
  const before = readFileSync(userConfig(), "utf8");
  response = await send("/api/config", "POST", { key: "shell", layer: "user", value: "zsh" });
  expect(response.status).toBe(400);
  expect(((await response.json()) as any).error).toBe('"shell" cannot be "zsh": it is not a shell (powershell, bash)');
  response = await send("/api/config", "POST", { key: "handoff.autoContinueLimit", layer: "user", value: "3" });
  expect(((await response.json()) as any).error).toContain("is not a whole number above zero");
  expect(readFileSync(userConfig(), "utf8")).toBe(before);

  // Unknown keys, missing layers and folders are refused.
  expect((await send("/api/config", "POST", { key: "nope", layer: "user", value: 1 })).status).toBe(400);
  expect((await send("/api/config", "POST", { key: "shell", layer: "project", value: "bash" })).status).toBe(400);
  expect((await send("/api/config", "POST", { key: "shell", layer: "user" })).status).toBe(400);

  // Clearing removes the key, and a section left empty; the value falls back to the layer below.
  response = await send("/api/config", "POST", { key: "handoff.contextShare", layer: "user", clear: true });
  response = await send("/api/config", "POST", { key: "handoff.autoContinue", layer: "user", clear: true });
  expect(readFileSync(userConfig(), "utf8")).toBe(JSON.stringify({ zebra: 1, model: "m1" }, null, 2) + "\n");
  expect(setting(await response.json(), "handoff.autoContinue")).toMatchObject({ value: true, source: "default" });
  // Clearing what is not there changes nothing.
  expect((await send("/api/config", "POST", { key: "provider", layer: "user", clear: true })).status).toBe(200);
  expect(readFileSync(userConfig(), "utf8")).toBe(JSON.stringify({ zebra: 1, model: "m1" }, null, 2) + "\n");
});

test("the prompt preview equals, byte for byte, what the first request of a session then started in that folder sends", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  // Every layer in play: a project prompt file, a user tool description, APPEND_SYSTEM.md, an
  // instruction file, and a project config that turns a tool off.
  write(join(box.work, ".quartermaster", "prompts", "SYSTEM.md"), "You are the project's agent in {{cwd}} on {{shell}}.\r\n\r\n{{instructions}}\r\n");
  write(join(box.home, "prompts", "tools", "read.md"), "Read a file. ({{os}})");
  write(join(box.home, "APPEND_SYSTEM.md"), "Be brief.");
  write(join(box.work, "AGENTS.md"), "Run the tests before saying done.");
  write(projectConfig(), JSON.stringify({ tools: { find: false } }));
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });

  const preview = await core.json(`/api/prompts/preview${q(box.work)}`);
  expect(preview.persona).toBeNull();
  expect(preview.system).toEqual({ name: "SYSTEM.md", source: join(box.work, ".quartermaster", "prompts", "SYSTEM.md"), layer: "project" });
  expect(preview.toolSources.read).toEqual({ name: "tools/read.md", source: join(box.home, "prompts", "tools", "read.md"), layer: "user" });
  expect(preview.toolSources.write.layer).toBe("builtin");
  expect(preview.appendSystem.map((p: any) => p.layer)).toEqual(["user"]);
  expect(preview.instructions.at(-1)).toEqual({ path: join(box.work, "AGENTS.md"), layer: "folder" });
  expect(preview.tools.map((t: any) => t.name)).toEqual(["read", "write", "edit", "shell", "grep", "ls", "job", "tasks", "web_search", "delegate", "stage_done"]);
  expect(preview.projectFiles).toEqual([".quartermaster/config.json", ".quartermaster/prompts/SYSTEM.md"]);

  // A session started in that folder, and its first request as the provider received it.
  fake.script({ chunks: ["Hi."] });
  const started = await send("/api/sessions", "POST", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(started.status).toBe(201);
  const { id } = (await started.json()) as any;
  expect((await send(`/api/sessions/${id}/messages`, "POST", { text: "hello" })).status).toBe(202);
  for (let i = 0; i < 200 && fake.requests.length === 0; i++) await Bun.sleep(25);
  const [request] = fake.requests;
  const body = request!.json;
  expect(body.system.map((block: any) => block.text).join("")).toBe(preview.systemPrompt);
  // On the wire the provider's format wraps each definition (its schema as `input_schema`, the
  // keys in its own order, flags of its own): the names and descriptions are the preview's
  // byte for byte, and each schema is the preview's parameters.
  expect(body.tools.map((t: any) => t.name)).toEqual(preview.tools.map((t: any) => t.name));
  for (const [i, tool] of preview.tools.entries()) {
    expect(body.tools[i].description).toBe(tool.description);
    expect(body.tools[i].input_schema).toEqual({ required: [], ...tool.parameters });
  }
  // And the record's own copy, from which every request is rebuilt and verified: byte for byte.
  const start = box.records()[0]!.find((e) => e.type === "session_start") as any;
  expect(start.systemPrompt).toBe(preview.systemPrompt);
  expect(JSON.stringify(start.tools)).toBe(JSON.stringify(preview.tools));
  expect(start.projectFiles).toEqual(expect.arrayContaining(preview.projectFiles));

  expect((await core.api("/api/prompts/preview")).status).toBe(400);
}, 30_000);

test("a custom base with no placeholders sends none of the discovered fragments", async () => {
  write(join(box.work, ".quartermaster", "prompts", "SYSTEM.md"), "My whole system prompt.");
  const persona = join(box.work, ".quartermaster", "prompts", "PERSONA.md");
  write(persona, "An unused role.");
  write(join(box.work, "AGENTS.md"), "Unused rules.");
  write(join(box.home, "skills", "testing", "SKILL.md"), "---\nname: testing\ndescription: Unused catalogue entry\n---\nBody.");
  write(join(box.home, "memory", "pinned-123456.md"), "---\ndescription: Unused pin\ntype: feedback\ncreated: 2026-12-11\npinned: true\n---\nBody.");
  write(join(box.home, "APPEND_SYSTEM.md"), " ");
  core = await serve(box);
  const preview = await core.json(`/api/prompts/preview${q(box.work)}`);
  expect(preview.systemPrompt).toBe("My whole system prompt.");
  expect(preview.systemSpans.map((span: any) => span.kind)).toEqual(["base_instructions"]);
  expect(preview.persona).toBeNull();
  expect(preview.files.find((f: any) => f.name === "PERSONA.md").source).toBe(persona);
  expect(preview.projectFiles).not.toContain(".quartermaster/prompts/PERSONA.md");
  expect(preview.appendSystem).toEqual([]);
  expect(preview.instructions).toEqual([]);
  expect(preview.skills).toEqual([expect.objectContaining({ name: "testing", sent: false })]);
  expect(preview.memory).toEqual({ text: "", index: [], pinned: [] });
  expect(preview.tools.some((t: any) => t.name === "memory_search")).toBe(true);
});

test("Settings lists and copies the skills heading, resolving project over user over built-in", async () => {
  const name = "SKILLS-HEADING.md";
  const user = join(box.home, "prompts", name);
  const project = join(box.work, ".quartermaster", "prompts", name);
  const projectFile = `.quartermaster/prompts/${name}`;
  const skill = join(box.home, "skills", "testing", "SKILL.md");
  write(skill, "---\nname: testing\ndescription: Check a fixture.\ndisable-model-invocation: true\n---\nBody.");
  core = await serve(box);
  const preview = () => core!.json(`/api/prompts/preview${q(box.work)}`);
  const copy = (layer: string) => send("/api/prompts/copy", "POST", { name, layer, cwd: box.work });
  expect((await preview()).skillsHeading).toBeNull();
  write(skill, "---\nname: testing\ndescription: Check a fixture.\n---\nBody.");

  expect((await preview()).skillsHeading).toEqual({ name, source: "builtin", layer: "builtin" });
  expect((await copy("user")).status).toBe(201);
  expect(readFileSync(user, "utf8")).toBe(BUILTIN_PROMPTS[name]!);
  expect((await preview()).skillsHeading).toEqual({ name, source: user, layer: "user" });
  expect((await copy("project")).status).toBe(201);
  const layered = await preview();
  expect(layered.skillsHeading).toEqual({ name, source: project, layer: "project" });
  expect(layered.projectFiles).toContain(projectFile);
  expect(layered.files.find((file: any) => file.name === name)).toMatchObject({ source: project, user: { path: user, exists: true }, project: { path: project, exists: true } });

  write(project, "\n");
  const blank = await preview();
  expect(blank.skillsHeading).toBeNull();
  expect(blank.projectFiles).not.toContain(projectFile);
  expect(blank.files.find((file: any) => file.name === name).source).toBe(project);
  expect(blank.systemPrompt).toContain("\n- testing: Check a fixture.");
  expect(blank.systemPrompt).not.toContain("Skills (announce the skill");
});

test("a built-in prompt file is copied to the user's or the project's folder, never over a file already there", async () => {
  core = await serve(box);
  const response = await send("/api/prompts/copy", "POST", { name: "tools/shell.md", layer: "project", cwd: box.work });
  expect(response.status).toBe(201);
  const file = join(box.work, ".quartermaster", "prompts", "tools", "shell.md");
  expect(await response.json()).toEqual({ file });
  expect(readFileSync(file, "utf8")).toBe(BUILTIN_PROMPTS["tools/shell.md"]!);

  const preview = await core.json(`/api/prompts/preview${q(box.work)}`);
  expect(preview.toolSources.shell).toEqual({ name: "tools/shell.md", source: file, layer: "project" });
  expect(preview.files.find((f: any) => f.name === "tools/shell.md")).toMatchObject({ layer: "project", project: { path: file, exists: true }, user: { exists: false } });

  writeFileSync(file, "changed");
  const again = await send("/api/prompts/copy", "POST", { name: "tools/shell.md", layer: "project", cwd: box.work });
  expect(again.status).toBe(409);
  expect(readFileSync(file, "utf8")).toBe("changed");

  const user = await send("/api/prompts/copy", "POST", { name: "SYSTEM.md", layer: "user" });
  expect(user.status).toBe(201);
  expect(existsSync(join(box.home, "prompts", "SYSTEM.md"))).toBe(true);
  expect((await send("/api/prompts/copy", "POST", { name: "NOPE.md", layer: "user" })).status).toBe(400);
  expect((await send("/api/prompts/copy", "POST", { name: "HANDOFF.md", layer: "project" })).status).toBe(400);
});

test("the always-allow rules are listed, user then project, and one is removed from its own file", async () => {
  const userRules = join(box.home, "permissions.json");
  const projectRules = join(box.work, ".quartermaster", "permissions.json");
  write(userRules, JSON.stringify({ rules: [{ tool: "write" }] }));
  write(projectRules, JSON.stringify({ note: "kept", rules: [{ tool: "shell", prefix: "bun test" }, { tool: "edit" }] }));
  core = await serve(box);

  const listed = await core.json(`/api/permission-rules${q(box.work)}`);
  expect(listed.rules).toEqual([
    { tool: "write", source: "user", file: userRules },
    { tool: "shell", prefix: "bun test", source: "project", file: projectRules },
    { tool: "edit", source: "project", file: projectRules },
  ]);
  expect((await core.json("/api/permission-rules")).rules).toHaveLength(1);

  const removed = await send("/api/permission-rules", "DELETE", { tool: "shell", prefix: "bun test", source: "project", cwd: box.work });
  expect(removed.status).toBe(200);
  expect(((await removed.json()) as any).rules.map((r: any) => r.tool)).toEqual(["write", "edit"]);
  expect(JSON.parse(readFileSync(projectRules, "utf8"))).toEqual({ note: "kept", rules: [{ tool: "edit" }] });

  // The same rule in the user's file is not there.
  expect((await send("/api/permission-rules", "DELETE", { tool: "edit", source: "user" })).status).toBe(404);
  expect((await send("/api/permission-rules", "DELETE", { tool: "write", source: "project" })).status).toBe(400);
});

test("a file Settings shows opens in the configured app; any other path is refused", async () => {
  const log = join(box.home, "..", "opened.jsonl");
  const opener = `"${process.execPath}" run "${join(import.meta.dir, "fake-editor.ts")}"`;
  write(projectConfig(), "{}");
  write(join(box.work, "secret.txt"), "no");
  core = await serve(box, { QM_OPEN_COMMAND: opener, QM_TEST_EDITOR_LOG: log });

  const response = await send("/api/files/open", "POST", { path: projectConfig(), cwd: box.work });
  expect(response.status).toBe(200);
  for (let i = 0; i < 200 && !existsSync(log); i++) await Bun.sleep(25);
  expect(JSON.parse(readFileSync(log, "utf8").trim())).toEqual({ path: projectConfig(), before: "{}" });

  expect((await send("/api/files/open", "POST", { path: join(box.work, "secret.txt"), cwd: box.work })).status).toBe(404);
  // A file the screen shows only for that folder needs the folder.
  expect((await send("/api/files/open", "POST", { path: projectConfig() })).status).toBe(404);
  expect((await send("/api/files/open", "POST", { path: "config.json" })).status).toBe(400);
});

test("with no QM_OPEN_COMMAND, Windows opens through ShellExecute, so a type with no app set gets the 'Open with' picker", () => {
  // `explorer.exe <file>` did nothing at all for a `.md` with no app set (ticket 13's manual check).
  const file = String.raw`C:\work\my project\.quartermaster\prompts\tools\ls.md`;
  expect(openCommand(file, "win32", undefined)).toEqual(["rundll32.exe", "shell32.dll,ShellExec_RunDLL", file]);
  expect(openCommand(file, "darwin", undefined)).toEqual(["open", file]);
  expect(openCommand(file, "linux", undefined)).toEqual(["xdg-open", file]);
  expect(openCommand(file, "win32", String.raw`"C:\Program Files\Ed\ed.exe" --wait`)).toEqual([String.raw`C:\Program Files\Ed\ed.exe`, "--wait", file]);
});

test("with extensions, skills, memory and MCP, the preview still equals the first request byte for byte, and labels {{skills}}, {{memory}} and the catalogue with their sources", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  const fixtures = join(import.meta.dir, "fixtures");
  // An extension with two tools, one sent in full by the project's `tools.core`; skills of both layers;
  // memories of both layers, some pinned; an MCP server with a catalogue and one with none yet.
  cpSync(join(fixtures, "extensions", "settings", "tally.ts"), join(box.home, "extensions", "tally.ts"));
  write(projectConfig(), JSON.stringify({ tools: { core: ["tally_count"] } }));
  cpSync(join(fixtures, "skills", "project-agents"), join(box.work, ".agents", "skills"), { recursive: true });
  cpSync(join(fixtures, "skills", "user-quartermaster"), join(box.home, "skills"), { recursive: true });
  cpSync(join(fixtures, "memory", "user"), join(box.home, "memory"), { recursive: true });
  cpSync(join(fixtures, "memory", "project"), join(box.work, ".quartermaster", "memory"), { recursive: true });
  const server = (name: string) => ({ command: process.execPath, args: [join(fixtures, "mcp", "stdio-server.ts"), name] });
  write(join(box.home, "mcp.json"), JSON.stringify({ mcpServers: { fx: server("fx"), later: server("later") } }));
  write(
    join(box.home, "mcp-catalogue", "fx.json"),
    JSON.stringify({
      server: "fx",
      configHash: configHash(server("fx")),
      builtAt: "2026-12-01T00:00:00.000Z",
      tools: [{ name: "echo", description: "Say it back.", inputSchema: { type: "object", properties: { text: { type: "string" } } } }],
    }),
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });

  const preview = await core.json(`/api/prompts/preview${q(box.work)}`);
  // The tool set as a session makes it: the built-ins, the core extension tool, then the lookup's two.
  expect(preview.tools.map((t: any) => t.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "memory_search", "memory_get", "tally_count", "tool_search", "use_tool", "web_search", "delegate", "stage_done"]);
  expect(preview.toolSources.tally_count).toEqual({ name: "tally", source: join(box.home, "extensions", "tally.ts"), layer: "user" });
  expect(preview.extensions.map((e: any) => [e.name, e.layer])).toEqual([["retro", "builtin"], ["mcp", "builtin"], ["tasks", "builtin"], ["tally", "user"]]);
  // The catalogue's lines, each with its source.
  expect(preview.catalogue.sources).toEqual([
    { source: "fx", by: "mcp", tools: ["mcp__fx__echo"] },
    { source: "tasks", by: "tasks", tools: ["tasks"] },
    { source: "tally", by: "tally", tools: ["tally_reset"] },
  ]);
  expect(preview.catalogue.late).toEqual([]);
  const search = preview.tools.find((t: any) => t.name === "tool_search");
  expect(search.description).toContain(preview.catalogue.text.trim());
  expect(preview.catalogue.text).not.toContain("later (tools not listed yet");
  // {{skills}} and {{memory}}, with their layers.
  expect(preview.skills.map((s: any) => s.layer)).toContain("project");
  expect(preview.skills.map((s: any) => s.layer)).toContain("user");
  expect(preview.memory.text.length).toBeGreaterThan(0);
  expect(preview.systemPrompt).toContain(preview.memory.text.trim());
  expect(new Set(preview.memory.pinned.map((m: any) => m.layer))).toEqual(new Set(["user", "project"]));
  expect(new Set(preview.memory.index.map((m: any) => m.layer))).toEqual(new Set(["user", "project"]));

  fake.script({ chunks: ["Hi."] });
  const started = await send("/api/sessions", "POST", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(started.status).toBe(201);
  const { id } = (await started.json()) as any;
  expect((await send(`/api/sessions/${id}/messages`, "POST", { text: "hello" })).status).toBe(202);
  for (let i = 0; i < 200 && fake.requests.length === 0; i++) await Bun.sleep(25);
  const body = fake.requests[0]!.json;
  expect(body.system.map((block: any) => block.text).join("")).toBe(preview.systemPrompt);
  expect(body.tools.map((t: any) => t.name)).toEqual(preview.tools.map((t: any) => t.name));
  for (const [i, tool] of preview.tools.entries()) expect(body.tools[i].description).toBe(tool.description);
  const start = box.records()[0]!.find((e) => e.type === "session_start") as any;
  expect(start.systemPrompt).toBe(preview.systemPrompt);
  expect(JSON.stringify(start.tools)).toBe(JSON.stringify(preview.tools));
  expect(start.projectFiles).toEqual(expect.arrayContaining(preview.projectFiles));
}, 30_000);

test("graphics accepts only two user choices and ignores project overrides", async () => {
  write(projectConfig(), JSON.stringify({ desktop: { graphics: "system" } }));
  core = await serve(box);
  const body = { key: "desktop.graphics", cwd: box.work, value: "system" };
  const view = await core.json("/api/config" + q(box.work));
  expect(setting(view, body.key)).toMatchObject({ value: "smooth", source: "default" });
  expect(view.windowGraphics).toBeUndefined();
  expect((await send("/api/config", "POST", { ...body, layer: "project" })).status).toBe(400);
  expect((await send("/api/config", "POST", { ...body, layer: "user", value: "--custom-switch" })).status).toBe(400);
  expect(existsSync(userConfig())).toBe(false);
  expect((await send("/api/config", "POST", { ...body, layer: "user" })).status).toBe(200);
  expect(JSON.parse(readFileSync(userConfig(), "utf8"))).toEqual({ desktop: { graphics: "system" } });
});

test("a project cannot save a weaker hard budget, but can tighten or clear its override", async () => {
  const limit = { amount: 10, unit: "USD", hard: true };
  write(userConfig(), JSON.stringify({ budgets: { session: limit } }));
  core = await serve(box);
  const project = { layer: "project", cwd: box.work, key: "budgets.session" };
  for (const value of [null, { ...limit, hard: false }, { ...limit, amount: 11 }]) {
    expect((await send("/api/config", "POST", { ...project, value })).status).toBe(400);
  }
  expect(existsSync(projectConfig())).toBe(false);
  expect((await send("/api/config", "POST", { ...project, value: { ...limit, amount: 9 } })).status).toBe(200);
  expect((await send("/api/config", "POST", { ...project, clear: true })).status).toBe(200);
});

test("a project value that loading would ignore for widening trust is refused on save", async () => {
  setPermissionLevel(box, "ask");
  core = await serve(box);
  const project = { layer: "project", cwd: box.work };
  expect((await send("/api/config", "POST", { ...project, key: "permissionLevel", value: "allow-edits" })).status).toBe(400);
  expect((await send("/api/config", "POST", { ...project, key: "retro.autoApply", value: true })).status).toBe(400);
  expect(existsSync(projectConfig())).toBe(false);
  // Narrowing is still a project's to choose.
  expect((await send("/api/config", "POST", { ...project, key: "retro.autoApply", value: false })).status).toBe(200);
  expect((await send("/api/config", "POST", { layer: "user", key: "permissionLevel", value: "allow-edits" })).status).toBe(200);
  expect((await send("/api/config", "POST", { ...project, key: "permissionLevel", value: "allow-edits" })).status).toBe(200);
});
