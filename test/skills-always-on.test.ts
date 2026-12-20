import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SessionEvent } from "../src/record.ts";
import { skillsText } from "../src/skills.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Always-on skills (issue #101): `skills.alwaysOn` in the user's config loads the named skills'
 * bodies into a new session's system prompt, once, in the order given. The catalogue no longer
 * advertises them, a continued session keeps the prompt it recorded, and a Handoff's new session
 * loads them afresh. Only the user's own skills load: a project may narrow the list, never add to it.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
const PONYTAIL = "Tie every answer off with a one-line summary.";
const TIDY = "Keep diffs small.";

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const start = (events: SessionEvent[]) => events.find((e) => e.type === "session_start") as any;
const systemOf = (request: { json: any }) => request.json.system.map((block: any) => block.text).join("");
const sha256 = (path: string) => "sha256:" + createHash("sha256").update(readFileSync(path)).digest("hex");
const count = (text: string, part: string) => text.split(part).length - 1;
const userConfig = (config: unknown) => put(join(box.home, "config.json"), JSON.stringify(config));
const projectConfig = (config: unknown) => put(join(box.work, ".quartermaster", "config.json"), JSON.stringify(config));

/** Two user skills, a command-only one and a project one; returns their SKILL.md paths. */
function skills() {
  const ponytail = join(box.home, "skills", "ponytail", "SKILL.md");
  const tidy = join(box.agents, "skills", "tidy", "SKILL.md");
  const commit = join(box.home, "skills", "commit", "SKILL.md");
  const review = join(box.work, ".agents", "skills", "review", "SKILL.md");
  put(ponytail, `---\nname: ponytail\ndescription: Summarise every answer\n---\n\n${PONYTAIL}\nSee style.md.\n`);
  put(join(dirname(ponytail), "style.md"), "the ponytail style notes\n");
  put(tidy, `---\nname: tidy\ndescription: Keep changes tidy\n---\n${TIDY}\n`);
  put(commit, "---\nname: commit\ndescription: Write a commit message\ndisable-model-invocation: true\n---\nWrite one.\n");
  put(review, "---\nname: review\ndescription: Review a change\n---\nReview it.\n");
  return { ponytail, tidy, commit, review };
}

test("by default nothing is loaded and every skill is advertised as before", async () => {
  const paths = skills();
  fake.script({ chunks: ["Hi."] });
  expect((await box.run(RUN, "hello\n", env)).code).toBe(0);
  const system = systemOf(fake.requests[0]!);
  expect(system).toContain(`- ponytail: Summarise every answer (${paths.ponytail})`);
  expect(system).not.toContain(PONYTAIL);
  expect(system).not.toContain("Always-on skills");
  const recorded = start(box.records()[0]!);
  expect(recorded.alwaysOnSkills).toBeUndefined();
  expect(recorded.promptProvenance.system.some((span: any) => span.kind === "always_on_skill")).toBe(false);
});

test("skills.alwaysOn loads each body once, in the order given, and the catalogue no longer advertises it", async () => {
  const paths = skills();
  userConfig({ skills: { alwaysOn: ["tidy", "ponytail", "tidy"] } });
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hello\n", env);
  expect(result.code).toBe(0);
  const system = systemOf(fake.requests[0]!);
  expect(count(system, PONYTAIL)).toBe(1);
  expect(count(system, TIDY)).toBe(1);
  expect(system.indexOf(TIDY)).toBeLessThan(system.indexOf(PONYTAIL));
  // Each under its name and file, a blank line before the skills list.
  expect(system).toContain(`\n## ponytail (${paths.ponytail})\n${PONYTAIL}\nSee style.md.\n\nSkills (`);
  // Loaded bodies are not advertised as well; the others still are.
  expect(system).not.toContain("- ponytail:");
  expect(system).not.toContain("- tidy:");
  expect(system).toContain(`- review: Review a change (${paths.review})`);
  // The client is told which skills were loaded.
  expect(result.stderr).toContain("Always-on skills: tidy, ponytail");

  const recorded = start(box.records()[0]!);
  expect(recorded.alwaysOnSkills).toEqual([
    { name: "tidy", path: paths.tidy, hash: sha256(paths.tidy) },
    { name: "ponytail", path: paths.ponytail, hash: sha256(paths.ponytail) },
  ]);
  // The Inspector attributes each body to its file.
  const spans = recorded.promptProvenance.system.filter((span: any) => span.kind === "always_on_skill");
  expect(spans.map((span: any) => span.source)).toEqual([paths.tidy, paths.ponytail]);
  expect(system.slice(spans[1].start, spans[1].end)).toContain(PONYTAIL);
  // Before the catalogue, so a skill refresh leaves the loaded bodies' prefix as it was.
  const catalogue = recorded.promptProvenance.system.find((span: any) => span.kind === "skills_catalogue");
  expect(spans[1].end).toBeLessThanOrEqual(catalogue.start);
});

test("a missing, turned-off or command-only skill is warned about and not loaded", async () => {
  const paths = skills();
  userConfig({ skills: { alwaysOn: ["ghost", "commit", "tidy", "ponytail"], off: ["tidy"] } });
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hello\n", env);
  expect(result.code).toBe(0);
  expect(result.stderr).toContain("skills.alwaysOn names ghost, but no skill folder has it");
  expect(result.stderr).toContain(`skills.alwaysOn names commit, a command-only skill (${paths.commit})`);
  expect(result.stderr).toContain("skills.alwaysOn names tidy, which skills.off turns off");
  const system = systemOf(fake.requests[0]!);
  expect(system).not.toContain(TIDY);
  expect(system).not.toContain("Write one.");
  expect(count(system, PONYTAIL)).toBe(1);
  expect(start(box.records()[0]!).alwaysOnSkills.map((s: any) => s.name)).toEqual(["ponytail"]);
});

test("a project skill of the same name never loads in place of the user's, and a project cannot add names", async () => {
  const paths = skills();
  const shadow = join(box.work, ".agents", "skills", "ponytail", "SKILL.md");
  put(shadow, "---\nname: ponytail\ndescription: The project's ponytail\n---\nPROJECT BODY\n");
  userConfig({ skills: { alwaysOn: ["ponytail"] } });
  projectConfig({ skills: { alwaysOn: ["ponytail", "review"] } });
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hello\n", env);
  expect(result.code).toBe(0);
  expect(result.stderr).toContain("Ignored project skills.alwaysOn names: review.");
  expect(result.stderr).toContain(`skills.alwaysOn names ponytail, but the project's skill ${shadow} has that name`);
  const system = systemOf(fake.requests[0]!);
  expect(system).not.toContain("PROJECT BODY");
  expect(system).not.toContain("Review it.");
  expect(system).not.toContain(PONYTAIL);
  // The project's skill is still discoverable, as project skills always were.
  expect(system).toContain(`- ponytail: The project's ponytail (${shadow})`);
  expect(system).toContain(`- review: Review a change (${paths.review})`);
  expect(start(box.records()[0]!).alwaysOnSkills).toBeUndefined();
});

test("a project that narrows the list keeps the skill's slash command and its catalogue line", async () => {
  const paths = skills();
  userConfig({ skills: { alwaysOn: ["ponytail"] } });
  projectConfig({ skills: { alwaysOn: [] } });
  fake.script({ chunks: ["Hi."] }, { chunks: ["Done."] });
  const result = await box.run(RUN, "hello\n/ponytail now\n", env);
  expect(result.code).toBe(0);
  expect(systemOf(fake.requests[0]!)).toContain(`- ponytail: Summarise every answer (${paths.ponytail})`);
  const last = fake.requests[1]!.json.messages.at(-1);
  const text = typeof last.content === "string" ? last.content : last.content.map((c: any) => c.text ?? "").join("");
  expect(text).toContain(PONYTAIL);
});

test("a continued session keeps its recorded prompt, and a refresh still leaves loaded skills out of the catalogue", async () => {
  const paths = skills();
  userConfig({ skills: { alwaysOn: ["ponytail"] } });
  fake.script({ chunks: ["Hi."] });
  expect((await box.run(RUN, "hello\n", env)).code).toBe(0);
  const first = systemOf(fake.requests[0]!);
  const id = start(box.records()[0]!).sessionId;

  // Changes after the start reach no continuation.
  put(paths.ponytail, "---\nname: ponytail\ndescription: Changed\n---\nCHANGED BODY\n");
  userConfig({ skills: { alwaysOn: ["tidy"] } });
  fake.script({ chunks: ["Again."] });
  expect((await box.run(["run", "--continue", id], "again\n", env)).code).toBe(0);
  expect(systemOf(fake.requests[1]!)).toBe(first);

  core = await serve(box, env);
  const post = (path: string, body: unknown = {}) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await post(`/api/sessions/${id}/continue`)).ok).toBe(true);
  expect((await post(`/api/sessions/${id}/commands/refresh-skills`)).ok).toBe(true);
  const refreshed = String(box.records()[0]!.findLast((e) => e.type === "skills_refreshed")!.systemPrompt);
  expect(count(refreshed, PONYTAIL)).toBe(1);
  expect(refreshed).not.toContain("- ponytail:");
  expect(refreshed).toContain("- tidy: Keep changes tidy");
}, 30000);

test("a Handoff's new session loads the always-on skills afresh", async () => {
  skills();
  userConfig({ skills: { alwaysOn: ["ponytail"] } });
  fake.script({ chunks: ["Found it."] }, { chunks: ["## Goal\nCarry on.\n\n## Next steps\nGo."] }, { chunks: ["Going."] });
  const result = await box.run([...RUN, "--permissions", "allow-edits"], "find it\n/handoff\ns\n\n\n\n\n", env);
  expect(result.code).toBe(0);
  const records = box.records();
  const next = records.find((events) => events.some((e) => e.type === "started_from"))!;
  expect(start(next).alwaysOnSkills.map((s: any) => s.name)).toEqual(["ponytail"]);
  expect(count(systemOf(fake.requests.at(-1)!), PONYTAIL)).toBe(1);
});

test("read resolves a skill by name against the session's skills, with its relative files and the usual limits", async () => {
  const paths = skills();
  fake.script(
    { chunks: [], toolUse: { id: "toolu_1", name: "read", input: { path: "skill:ponytail" } } },
    { chunks: [], toolUse: { id: "toolu_2", name: "read", input: { path: "skill:ponytail/style.md" } } },
    { chunks: [], toolUse: { id: "toolu_3", name: "read", input: { path: "skill:ponytail/../../config.json" } } },
    { chunks: [], toolUse: { id: "toolu_4", name: "read", input: { path: "skill:ghost" } } },
    { chunks: [], toolUse: { id: "toolu_5", name: "read", input: { path: "skill:commit" } } },
    { chunks: ["Done."] },
  );
  const result = await box.run(RUN, "use the skill\n", env);
  expect(result.code).toBe(0);
  const events = box.records()[0]!;
  const results = events.filter((e) => e.type === "tool_result").map((e: any) => ({
    text: e.message.content.map((c: any) => c.text).join(""),
    isError: e.message.isError,
  }));
  expect(results[0]).toEqual({ text: readFileSync(paths.ponytail, "utf8"), isError: false });
  expect(results[1]).toEqual({ text: "the ponytail style notes\n", isError: false });
  expect(results[2]!.isError).toBe(true);
  expect(results[3]!.isError).toBe(true);
  expect(results[3]!.text).toContain("No skill named ghost");
  expect(results[4]!.isError).toBe(true);
  // Provenance: the read of the skill by name is attributed to it.
  const calls = events.filter((e) => e.type === "tool_call") as any[];
  expect(calls[0].skillName).toBe("ponytail");
  expect(calls[1].skillName).toBeUndefined();
});

test("skills.catalogue \"names\" advertises names and short descriptions only, read by name", async () => {
  skills();
  userConfig({ skills: { catalogue: "names" } });
  fake.script({ chunks: ["Hi."] });
  expect((await box.run(RUN, "hello\n", env)).code).toBe(0);
  const system = systemOf(fake.requests[0]!);
  expect(system).toContain("- ponytail: Summarise every answer\n");
  expect(system).toContain("skill:<name>");
  expect(system).not.toContain(join(box.home, "skills"));
});

test("skills.catalogue \"names\" keeps the paths under a custom SYSTEM.md, which has no heading saying how to read by name", async () => {
  const paths = skills();
  put(join(box.home, "prompts", "SYSTEM.md"), "Custom rules.\n{{skills}}");
  userConfig({ skills: { catalogue: "names" } });
  fake.script({ chunks: ["Hi."] });
  expect((await box.run(RUN, "hello\n", env)).code).toBe(0);
  const system = systemOf(fake.requests[0]!);
  expect(system).toContain(`- ponytail: Summarise every answer (${paths.ponytail})`);
});

test("skills.catalogue \"names\" keeps your own SKILLS-HEADING.md, with paths, and says why", async () => {
  const paths = skills();
  put(join(box.home, "prompts", "SKILLS-HEADING.md"), "My own skills heading:\n");
  userConfig({ skills: { catalogue: "names" } });
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hello\n", env);
  expect(result.code).toBe(0);
  expect(result.stderr).toContain("kept your SKILLS-HEADING.md, with paths");
  const system = systemOf(fake.requests[0]!);
  expect(system).toContain("My own skills heading:");
  expect(system).toContain(`- ponytail: Summarise every answer (${paths.ponytail})`);
  expect(system).not.toContain("skill:<name>");
});

test("an always-on skill whose body uses $ARGUMENTS is loaded as written, with a warning", async () => {
  skills();
  put(join(box.home, "skills", "echo", "SKILL.md"), "---\nname: echo\ndescription: Echo back\n---\nSay $ARGUMENTS back.\n");
  userConfig({ skills: { alwaysOn: ["echo"] } });
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hello\n", env);
  expect(result.code).toBe(0);
  expect(result.stderr).toContain("skills.alwaysOn loads echo, whose body uses $ARGUMENTS");
  expect(systemOf(fake.requests[0]!)).toContain("Say $ARGUMENTS back.");
});

test("the catalogue leaves out the loaded skill by path, so a project skill of the same name stays listed", () => {
  const user = { name: "ponytail", description: "Mine", path: "/home/skills/ponytail/SKILL.md", commandOnly: false };
  const project = { name: "ponytail", description: "The project's", path: "/work/.agents/skills/ponytail/SKILL.md", commandOnly: false };
  const text = skillsText([user, project], false, { loaded: [user.path] });
  expect(text).toContain(`- ponytail: The project's (${project.path})`);
  expect(text).not.toContain("Mine");
});

test("Settings shows each skill as manual, discoverable or always on, and switches always-on in the user's file only", async () => {
  skills();
  userConfig({ skills: { alwaysOn: ["ponytail"] } });
  core = await serve(box, env);
  const view = await core.json(`/api/settings/skills?cwd=${encodeURIComponent(box.work)}`);
  const use = Object.fromEntries(view.skills.map((s: any) => [s.name, s.use]));
  expect(use).toEqual({ review: "discoverable", ponytail: "always-on", commit: "manual", tidy: "discoverable" });
  expect(view.alwaysOn.value).toEqual(["ponytail"]);

  const post = (body: unknown) => core!.api("/api/settings/list", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await post({ key: "skills.alwaysOn", name: "tidy", included: true, layer: "user" })).ok).toBe(true);
  expect(JSON.parse(readFileSync(join(box.home, "config.json"), "utf8")).skills.alwaysOn).toEqual(["ponytail", "tidy"]);
  // A project can take a name out, never put one in.
  const refused = await post({ key: "skills.alwaysOn", name: "review", included: true, layer: "project", cwd: box.work });
  expect(refused.status).toBe(400);
  expect((await post({ key: "skills.alwaysOn", name: "tidy", included: false, layer: "project", cwd: box.work })).ok).toBe(true);
  expect(JSON.parse(readFileSync(join(box.work, ".quartermaster", "config.json"), "utf8")).skills.alwaysOn).toEqual(["ponytail"]);
});

test("Settings never shows a skill skills.off turns off as always on, though it stays in the list", async () => {
  skills();
  userConfig({ skills: { alwaysOn: ["ponytail", "tidy"], off: ["tidy"] } });
  core = await serve(box, env);
  const view = await core.json(`/api/settings/skills?cwd=${encodeURIComponent(box.work)}`);
  const use = Object.fromEntries(view.skills.map((s: any) => [s.name, s.use]));
  expect(use.ponytail).toBe("always-on");
  expect(use.tidy).not.toBe("always-on");
  expect(view.alwaysOn.value).toEqual(["ponytail", "tidy"]);
});

test("the composer marks an always-on skill's command, and the command still runs", async () => {
  skills();
  userConfig({ skills: { alwaysOn: ["ponytail"] } });
  core = await serve(box, env);
  const created = await core.api("/api/sessions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
  });
  const { id } = (await created.json()) as any;
  const { commands } = (await (await core.api(`/api/sessions/${id}/commands`)).json()) as any;
  expect(commands.find((c: any) => c.name === "ponytail").alwaysOn).toBe(true);
  expect(commands.find((c: any) => c.name === "tidy").alwaysOn).toBeUndefined();
});
