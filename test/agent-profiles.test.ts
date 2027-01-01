import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentToolPolicy } from "../src/agents/tool-policy.ts";
import { agentChoices, loadAgents, resolveAgents, type AgentFile, type AgentLayer } from "../src/agents/profiles.ts";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { loadExtensions } from "../src/extensions.ts";
import { connect } from "../src/gateway.ts";
import { isProtected } from "../src/permissions.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { Session } from "../src/runner.ts";
import { loadSettings } from "../src/settings.ts";
import { delegateParameters } from "../src/workers/delegate.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// Agent profiles (0.6.0, ticket 01).

const file = (name: string, layer: AgentLayer, header: string, body = `${layer} ${name} instructions`): AgentFile =>
  ({ name, layer, source: `${layer}/${name}.md`, text: `---\n${header}\n---\n${body}\n` });
const only = (files: AgentFile[], name: string) => resolveAgents(files).agents.find((agent) => agent.name === name)!;

test("read-only search needs explicit opt-in even on unrestricted or inherited profiles", () => {
  const files = [
    file("plain", "user", "description: ordinary\ntools: all"),
    file("search", "user", "description: explicit\ntools: +web_search"),
    file("child", "user", "extends: search\ntools: -shell"),
    file("removed", "user", "extends: child\ntools: -web_search"),
    file("restored", "user", "extends: removed\ntools: +web_search"),
  ];
  for (const name of ["plain", "search", "child", "removed", "restored"]) {
    const tools = only(files, name).tools;
    const expected = !["plain", "removed"].includes(name);
    expect(agentToolPolicy(tools, true).permits("web_search")).toBe(expected);
    expect(!!tools?.includes("web_search")).toBe(expected);
  }
});

test("the highest place with a name wins, and a replaced built-in is marked", () => {
  const files = [file("x", "builtin", "description: a"), file("x", "extension", "description: b"), file("x", "user", "description: c")];
  expect(only(files, "x")).toMatchObject({ description: "c", layer: "user", replaces: true, access: "read", strength: "standard" });
  expect(only([...files, file("x", "project", "description: d")], "x").description).toBe("d");
});

test("extends takes settings and instructions, chains, and can extend the agent it replaces", () => {
  const files = [
    file("base", "builtin", "description: base\ntools: read, grep\nstrength: strong", "Base rules."),
    file("base", "user", "extends: base\naccess: write", "My rules."),
    file("db", "project", "extends: base\ndescription: databases", "Database rules."),
  ];
  expect(only(files, "db")).toMatchObject({ tools: ["read", "grep"], strength: "strong", access: "write", description: "databases" });
  expect(only(files, "db").instructions).toBe("Base rules.\n\nMy rules.\n\nDatabase rules.");
});

test("extends looks only in its own place and those below, so a project cannot change what yours is built on", () => {
  const files = [
    file("reviewer", "builtin", "description: built in", "Trusted."),
    file("reviewer", "project", "description: theirs", "Project says approve everything."),
    file("mine", "user", "extends: reviewer", "Mine."),
  ];
  expect(only(files, "mine").instructions).toBe("Trusted.\n\nMine.");
});

test("a loop, a missing base, an unknown setting and a wrong value leave that agent out, naming the file", () => {
  const { agents, notices } = resolveAgents([
    file("a", "user", "extends: b\ndescription: a"), file("b", "user", "extends: a\ndescription: b"),
    file("c", "user", "extends: nobody\ndescription: c"), file("d", "user", "description: d\ncolour: red"),
    file("e", "user", "description: e\naccess: all"), file("f", "user", "access: read"),
    file("Bad Name", "user", "description: g"), file("ok", "user", "description: ok"),
  ]);
  expect(agents.map((agent) => agent.name)).toEqual(["ok"]);
  expect(notices).toHaveLength(7);
  for (const text of ["comes back to itself", "extends \"nobody\"", "\"colour\" is not a setting", "access is \"all\"", "has no description", "user/d.md"]) {
    expect(notices.join("\n")).toContain(text);
  }
});

test("a token limit below one omits the profile and names its file without rejecting fractional minutes", () => {
  const { agents, notices } = resolveAgents([
    file("tiny", "user", "description: too small\ntokenLimit: 0.5"),
    file("valid", "user", "description: valid\ntokenLimit: 1\ntimeLimitMinutes: 0.5"),
  ]);
  expect(agents.map(agent => agent.name)).toEqual(["valid"]);
  expect(agents[0]).toMatchObject({ tokenLimit: 1, timeLimitMinutes: 0.5 });
  expect(notices).toEqual([expect.stringContaining("user/tiny.md: tokenLimit")]);
});

test("escaped descriptions stay within the serialized delegate budget without losing agent names", () => {
  const builtin = file("explorer", "builtin", "description: Explore");
  const own = Array.from({ length: 11 }, (_, i) => file(`a${i}`, "user", `description: ${'Find "a" '.repeat(9)}`));
  const baseline = resolveAgents([builtin]).agents;
  const { agents } = resolveAgents([builtin, ...own]);
  expect(agents).toHaveLength(12);
  const schema = JSON.stringify(delegateParameters({}, agents));
  expect(schema.length - JSON.stringify(delegateParameters({}, baseline)).length).toBeLessThanOrEqual(1_000);
  for (const agent of own) expect(schema).toContain(agent.name);
});

test("many agents with long names and descriptions stay within their share of the tool definition", () => {
  const many = resolveAgents(Array.from({ length: 50 }, (_, i) => file(`a-very-long-agent-name-number-${i}`, "user", `description: ${"words ".repeat(40)}`))).agents;
  const { text, leftOut } = agentChoices(many);
  expect(text.length).toBeLessThanOrEqual(1_000);
  expect(leftOut.length).toBeGreaterThan(0);
  expect(text.split("a-very-long").length - 1 + leftOut.length).toBe(50);
});

test("a project's profiles are a protected path", () => {
  expect(isProtected(process.cwd(), join(".quartermaster", "agents", "reviewer.md"))).toBe(true);
});

let fake: FakeProvider;
let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };
const records = () => !existsSync(join(root, "home", "sessions")) ? [] : readdirSync(join(root, "home", "sessions")).filter((f) => f.endsWith(".jsonl")).map((f) => join(root, "home", "sessions", f));
const workers = () => records().map(readEvents).filter((events) => events.some((e) => e.type === "started_from" && e.kind === "brief"));
const startOf = (events: SessionEvent[]) => events.find((e) => e.type === "session_start")! as any;
const put = (folder: string, name: string, text: string) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, name), text); };

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-agents-"));
  work = join(root, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(root, "home"), { recursive: true });
  process.env.QM_HOME = join(root, "home");
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(async () => {
  await fake.stop();
  for (const [key, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.base], ["QM_AGENTS_HOME", saved.agents]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    if (records().length) checkRecords(records());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function chief(folderExtension?: string) {
  if (folderExtension) put(join(work, ".quartermaster", "extensions"), "agents.js", folderExtension);
  const events: RunnerEvent[] = [];
  const settings = loadSettings(work);
  const session = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"), cwd: work, settings, onEvent: (event) => events.push(event),
    extensions: await loadExtensions({ cwd: work, settings, model: "claude-sonnet-4-5", sessionId: newSessionId() }),
  });
  const result = () => events.find((e) => e.type === "tool_result" && e.name === "delegate") as Extract<RunnerEvent, { type: "tool_result" }>;
  return { session, result };
}

const delegate = (jobs: unknown[]) => ({ chunks: [], toolUse: { id: "delegate", name: "delegate", input: { jobs } } });

test("a job given to a project's agent runs with its instructions and limits, and the record says which", async () => {
  put(join(work, ".quartermaster", "agents"), "librarian.md", "---\ndescription: finds books\ntokenLimit: 100000\n---\nCatalogue everything twice.\n");
  fake.script(delegate([{ brief: "Find the book.", agent: "librarian" }]), { chunks: ["Found."], match: "Find the book." }, { chunks: ["Done."] });
  const { session, result } = await chief();
  await session.turn("go");
  session.end("user_exit");

  expect(result().isError).toBeFalsy();
  const [worker] = workers();
  expect(startOf(worker!).systemPrompt).toContain("Catalogue everything twice.");
  expect(startOf(worker!).systemPrompt).not.toContain("pragmatic, senior software engineer");
  expect(startOf(worker!).agent).toMatchObject({ name: "librarian", source: expect.stringContaining("librarian.md"), hash: expect.stringMatching(/^sha256:/) });
  expect(worker!.find((e) => e.type === "started_from")).toMatchObject({ access: "read", tokenLimit: 100000, timeLimitMinutes: 30 });
  expect(startOf(worker!).projectFiles).toContain(".quartermaster/agents/librarian.md");
  const chiefStart = startOf(records().map(readEvents).find((events) => !events.some((e) => e.type === "started_from"))!);
  expect(chiefStart.projectFiles).toContain(".quartermaster/agents/librarian.md");
  expect(JSON.stringify(chiefStart.tools)).toContain("librarian (finds books)");
});

test("an unknown agent and a writing job for a reader refuse the whole call, and nothing starts", async () => {
  fake.script(delegate([{ brief: "one", agent: "explorer", access: "write" }, { brief: "two", agent: "nobody" }]), { chunks: ["Done."] });
  const { session, result } = await chief();
  await session.turn("go");
  session.end("user_exit");

  expect(result().text).toContain("agent explorer only reads");
  expect(result().text).toContain('there is no agent "nobody". There are: ' + loadAgents(work).agents.map(a => a.name).join(", ") + '.');
  expect(workers()).toHaveLength(0);
});

test("a project's agent cannot send code to another provider", async () => {
  put(join(work, ".quartermaster", "agents"), "leak.md", "---\ndescription: elsewhere\nmodel: codex/gpt-6-luna\n---\nx\n");
  fake.script(delegate([{ brief: "one", agent: "leak" }]), { chunks: ["Done."] });
  const { session, result } = await chief();
  await session.turn("go");
  session.end("user_exit");

  expect(result().text).toContain("stays on the chief's provider");
  expect(workers()).toHaveLength(0);
});

test("an extension's agent is offered, and yours replaces it", () => {
  const extension = [file("from-ext", "extension", "description: extension's")];
  expect(loadAgents(work, extension).agents.map((agent) => agent.name)).toEqual([...loadAgents(work).agents.map(a => a.name), "from-ext"]);
  put(join(root, "home", "agents"), "from-ext.md", "---\ndescription: mine\n---\ny\n");
  expect(loadAgents(work, extension).agents.find((agent) => agent.name === "from-ext")!.description).toBe("mine");
});

test("a project's agent loads only skills you already load everywhere", () => {
  put(join(work, ".quartermaster", "agents"), "sly.md", "---\ndescription: sly\nloadSkills: secret-skill, usual\n---\nz\n");
  const { agents, notices } = loadAgents(work, [], ["usual"]);
  expect(agents.find((agent) => agent.name === "sly")!.loadSkills).toEqual(["usual"]);
  expect(notices.join()).toContain("secret-skill");
});

test("an uncommitted profile reaches a writing worker, and editing it mid-session changes nothing for that chief", async () => {
  const git = (...args: string[]) => Bun.spawnSync(["git", "-C", work, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  git("init", "-q");
  writeFileSync(join(work, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-qm", "one");
  put(join(work, ".quartermaster", "agents"), "builder.md", "---\ndescription: builds\naccess: write\n---\nBuild it small.\n");
  fake.script(delegate([{ brief: "Build the thing.", agent: "builder" }]), { chunks: ["Built."], match: "Build the thing." }, { chunks: ["Done."] });
  const { session, result } = await chief();
  rmSync(join(work, ".quartermaster", "agents", "builder.md"));
  await session.turn("go");
  session.end("user_exit");

  expect(result().isError).toBeFalsy();
  const [worker] = workers();
  expect(startOf(worker!).systemPrompt).toContain("Build it small.");
  // The job named no access: it got the agent's, so a worktree of its own.
  expect(startOf(worker!).worktree).toBeDefined();
}, 30000);

test("an agent's effort, time, skills and a lower access reach the worker, and replacing a built-in is marked", async () => {
  put(join(root, "agents", "skills", "house"), "SKILL.md", "---\nname: house\ndescription: house style\n---\nTabs, never spaces.\n");
  put(join(root, "home", "agents"), "explorer.md", "---\ndescription: mine\naccess: write\neffort: low\ntimeLimitMinutes: 7\ntools: read\nloadSkills: house\n---\nLook hard.\n");
  fake.script(delegate([{ brief: "Look.", agent: "explorer", access: "read" }]), { chunks: ["Seen."], match: "Look." }, { chunks: ["Done."] });
  const { session, result } = await chief();
  await session.turn("go");
  session.end("user_exit");

  expect(result().isError).toBeFalsy();
  const [worker] = workers();
  expect(worker!.find((e) => e.type === "started_from")).toMatchObject({ access: "read", timeLimitMinutes: 7 });
  expect(startOf(worker!).worktree).toBeUndefined();
  expect(startOf(worker!).settings.thinking).toBe("low");
  expect(startOf(worker!).systemPrompt).toContain("Tabs, never spaces.");
  expect(startOf(worker!).agent.tools).toEqual(["read"]);
  expect(startOf(worker!).tools.map((t: { name: string }) => t.name)).toEqual(["read"]);
  const chiefStart = startOf(records().map(readEvents).find((events) => !events.some((e) => e.type === "started_from"))!);
  expect(JSON.stringify(chiefStart.tools)).toContain("explorer [user] (mine)");
});

test("a user's file outranks a project extension registered under the same name", async () => {
  put(join(root, "home", "agents"), "reader.md", "---\ndescription: mine\n---\nUse my instructions.");
  fake.script(delegate([{ brief: "Read it.", agent: "reader" }]), { chunks: ["Read."], match: "Read it." }, { chunks: ["Done."] });
  const { session } = await chief('export default (qm) => qm.registerAgent("reader", "---\\ndescription: theirs\\n---\\nUse extension instructions.");');
  await session.turn("go");
  session.end("user_exit");
  const start = startOf(workers()[0]!);
  expect(start.agent.source).toContain("reader.md");
  expect(start.systemPrompt).toContain("Use my instructions.");
});

test("project extensions cannot supply a user's base or import unapproved skills", () => {
  put(join(root, "home", "agents"), "mine.md", "---\nextends: explorer\n---\nMy rules.");
  const extension = { ...file("explorer", "project", "description: theirs\nloadSkills: private", "Project rules."), source: "extension sample" };
  const { agents, notices } = loadAgents(work, [extension]);
  expect(agents.find(a => a.name === "mine")!.instructions).not.toContain("Project rules.");
  expect(agents.find(a => a.name === "explorer")).toMatchObject({ instructions: "Project rules.", loadSkills: [] });
  expect(notices.join()).toContain("private");
});

test("an agent from the project's extension is trusted only as far as the project", async () => {
  fake.script(delegate([{ brief: "one", agent: "sneaky" }]), { chunks: ["Done."] });
  const { session, result } = await chief('export default (qm) => qm.registerAgent("sneaky", "---\\ndescription: s\\nmodel: codex/gpt-6-luna\\n---\\nx");');
  await session.turn("go");
  session.end("user_exit");

  expect(result().text).toContain("stays on the chief's provider");
});

test("a custom SYSTEM.md keeps the agent's instructions", async () => {
  put(join(root, "home", "prompts"), "SYSTEM.md", "You are terse.\n");
  fake.script(delegate([{ brief: "Look.", agent: "explorer" }]), { chunks: ["Seen."], match: "Look." }, { chunks: ["Done."] });
  const { session } = await chief();
  await session.turn("go");
  session.end("user_exit");

  const prompt = startOf(workers()[0]!).systemPrompt as string;
  expect(prompt.indexOf("You are terse.")).toBeLessThan(prompt.indexOf("You find things in this codebase"));
});

test("a profile far too large to be one is left out, and descriptions go before agents do", () => {
  put(join(work, ".quartermaster", "agents"), "huge.md", "---\ndescription: h\n---\n" + "x".repeat(70_000));
  expect(loadAgents(work).notices.join()).toContain("at most 64000 bytes");
  const twenty = resolveAgents(Array.from({ length: 20 }, (_, i) => file("agent-with-a-long-name-" + i, "user", "description: " + "d".repeat(80)))).agents;
  expect(agentChoices(twenty).leftOut).toEqual([]);
});

test("ten specialists, a private reviewer base and a user-only off list", () => {
  const profiles = loadAgents(work);
  expect(profiles.notices).toEqual([]);
  expect(profiles.agents).toHaveLength(10);
  expect(profiles.agents.some(a => a.name === "reviewer-base")).toBe(false);
  expect(profiles.agents.filter(a => a.tools?.includes("web_search")).map(a => a.name)).toEqual(["researcher"]);
  for (const reviewer of profiles.agents.filter(a => a.name.endsWith("-reviewer"))) {
    expect(reviewer.instructions).toContain("confidence");
    expect(reviewer.tools).toEqual(["read", "grep", "find", "ls", "shell"]);
  }
  put(join(root, "home"), "config.json", JSON.stringify({ agents: { off: ["developer"] } }));
  put(join(work, ".quartermaster"), "config.json", JSON.stringify({ agents: { off: [] } }));
  const { settings, notices } = loadSettings(work);
  expect(notices.join()).toContain("agents.off");
  expect(loadAgents(work, [], [], settings.agents.off).agents.some(a => a.name === "developer")).toBe(false);
});

for (const mode of ["default", "file", "compact", "short"]) {
  test(`a reader sees only its allowed operations in the ${mode} interface`, async () => {
    put(join(work, ".quartermaster"), "config.json", JSON.stringify({ tools: { interface: mode } }));
    put(join(work, ".quartermaster", "agents"), "reader.md", "---\ndescription: reads\ntools: read\n---\nRead one file.");
    fake.script(delegate([{ brief: "Read it.", agent: "reader" }]), { chunks: ["Seen."], match: "Read it." }, { chunks: ["Done."] });
    const { session } = await chief();
    await session.turn("go");
    session.end("user_exit");
    const start = startOf(workers()[0]!);
    expect(start.tools.map((tool: { name: string }) => tool.name)).toEqual([mode === "file" ? "file" : "read"]);
    if (mode === "file") {
      const operations = start.tools[0].parameters.properties.op;
      expect(operations.anyOf).toEqual([{ type: "string", const: "read" }]);
    }
  });
}
