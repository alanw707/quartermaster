import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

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
const lastUserText = (request: { json: any }) => {
  const last = request.json.messages.at(-1);
  return typeof last.content === "string" ? last.content : last.content.map((c: any) => c.text ?? "").join("");
};
const sha256 = (path: string) => "sha256:" + createHash("sha256").update(readFileSync(path)).digest("hex");

/** The fixture skills in test/fixtures/skills/, copied into the four folders; returns the paths of their SKILL.md files. */
function fixtureSkills() {
  const fixtures = join(import.meta.dir, "fixtures", "skills");
  const projectAgents = join(box.work, ".agents", "skills");
  const projectQm = join(box.work, ".quartermaster", "skills");
  const userQm = join(box.home, "skills");
  const userAgents = join(box.agents, "skills");
  cpSync(join(fixtures, "project-agents"), projectAgents, { recursive: true });
  cpSync(join(fixtures, "project-quartermaster"), projectQm, { recursive: true });
  cpSync(join(fixtures, "user-quartermaster"), userQm, { recursive: true });
  cpSync(join(fixtures, "user-agents"), userAgents, { recursive: true });
  return {
    review: join(projectAgents, "review", "SKILL.md"),
    reviewClash: join(projectQm, "review", "SKILL.md"),
    badName: join(projectQm, "Bad-Name", "SKILL.md"),
    deploy: join(projectQm, "ops", "deploy", "SKILL.md"),
    noDescription: join(userQm, "silent", "SKILL.md"),
    commit: join(userQm, "commit", "SKILL.md"),
    explain: join(userAgents, "explain", "SKILL.md"),
    end: join(userAgents, "end", "SKILL.md"),
  };
}

test("the first request's system prompt lists the skills the model may use, in order; session_start records every skill", async () => {
  const paths = fixtureSkills();
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(0);
  const system = systemOf(fake.requests[0]!);
  expect(system).toContain(
    [
      "Skills (announce the skill by name, then use the read tool, not shell, to load and follow its SKILL.md):",
      `- review: Review a change for bugs (${paths.review})`,
      `- deploy: Deploy: the steps, in order (${paths.deploy})`,
      `- end: Clashes with the built-in /end (${paths.end})`,
      `- explain: Explain code (${paths.explain})`,
    ].join("\n"),
  );
  // Command-only, invalid and clashing skills are not listed.
  // The skill named like the built-in /end is still the model's to use: only its command is shadowed.
  expect(result.stderr).toContain(`the skill end (${paths.end}) is not a command: /end is already one`);
  for (const left of ["commit", "Bad-Name", "silent", "The project's other review"]) expect(system).not.toContain(left);

  const recorded = start(box.records()[0]!).skills;
  expect(recorded).toEqual([
    { name: "review", path: paths.review, hash: sha256(paths.review) },
    { name: "deploy", path: paths.deploy, hash: sha256(paths.deploy) },
    { name: "commit", path: paths.commit, hash: sha256(paths.commit), commandOnly: true },
    { name: "end", path: paths.end, hash: sha256(paths.end) },
    { name: "explain", path: paths.explain, hash: sha256(paths.explain) },
  ]);
  // The project's skills are project files, listed as every one is.
  expect(start(box.records()[0]!).projectFiles).toEqual([".agents/skills/review/SKILL.md", ".quartermaster/skills/ops/deploy/SKILL.md"]);
  expect(result.stderr).toContain("Project files: .agents/skills/review/SKILL.md, .quartermaster/skills/ops/deploy/SKILL.md");
  // Each skipped skill is warned about once, at start.
  expect(result.stderr).toContain(`the skill ${paths.badName} is skipped`);
  expect(result.stderr).toContain(`the skill review in ${paths.reviewClash} is skipped`);
  expect(result.stderr).toContain(`the skill ${paths.noDescription} is skipped: it has no description`);
});

test("the composed preview matches the first request without duplicating role, skills, rules or memory", async () => {
  const paths = fixtureSkills();
  const role = "Role from the user.";
  const rule = "Check focused tests.";
  put(join(box.home, "prompts", "PERSONA.md"), role);
  put(join(box.work, "AGENTS.md"), rule);
  put(join(box.home, "memory", "note-123456.md"), "---\ndescription: Remember the fixtures\ntype: feedback\ncreated: 2026-12-11\npinned: true\n---\nPinned fixture body.");
  put(join(box.home, "APPEND_SYSTEM.md"), "User addition");
  put(join(box.work, ".quartermaster", "APPEND_SYSTEM.md"), "Project addition");
  fake.script({ chunks: ["Hi."] });
  core = await serve(box, env);
  const preview = await core.json(`/api/prompts/preview?cwd=${encodeURIComponent(box.work)}`);
  const { os, shell, date, cwd } = preview.environment;
  expect(preview.persona).toMatchObject({ name: "PERSONA.md", layer: "user" });
  expect(preview.memory.pinned.map((entry: any) => entry.id)).toEqual(["note-123456"]);
  expect(preview.systemPrompt).toBe([
    role, "", "You are an autonomous coding agent. Read files before editing; prefer targeted edits over full rewrites. Solve the root problem end-to-end without scope creep. Verify changes with builds or tests using quiet flags. Ask before destructive commands. Honor all explicit approval requirements.", "", `OS: ${os} | Shell: ${shell} | Date: ${date}`, `Repo: ${cwd}`,
    "Skills (announce the skill by name, then use the read tool, not shell, to load and follow its SKILL.md):",
    `- review: Review a change for bugs (${paths.review})`,
    `- deploy: Deploy: the steps, in order (${paths.deploy})`,
    `- end: Clashes with the built-in /end (${paths.end})`,
    `- explain: Explain code (${paths.explain})`,
    "", "AGENTS.md", rule, preview.memory.text, "", "User addition", "", "Project addition",
  ].join("\n"));
  expect(preview.systemSpans.map((span: any) => span.kind)).toEqual([
    "persona", "base_instructions", "skills_heading", "skills_catalogue", "instruction_file", "startup_memory", "base_instructions", "base_instructions",
  ]);
  expect(preview.skills.map((s: any) => [s.name, s.layer, s.commandOnly])).toEqual([
    ["review", "project", false],
    ["deploy", "project", false],
    ["commit", "user", true],
    ["end", "user", false],
    ["explain", "user", false],
  ]);
  expect(preview.notices).toContainEqual(expect.stringContaining(`the skill ${paths.noDescription} is skipped`));

  const created = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
  });
  const { id } = (await created.json()) as any;
  await core.api(`/api/sessions/${id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hello" }) });
  for (let i = 0; i < 1500 && fake.requests.length < 1; i++) await Bun.sleep(10);
  expect(fake.requests[0]!.json.system).toEqual([{ type: "text", text: preview.systemPrompt, cache_control: { type: "ephemeral" } }]);
  expect(start(box.records()[0]!).promptProvenance.system).toEqual(preview.systemSpans);
});

test("the first request and session_start attribute the heading separately from the generated listings", async () => {
  const name = "SKILLS-HEADING.md";
  const project = join(box.work, ".quartermaster", "prompts", name);
  const heading = "Project skill guide 🧰 {{cwd}}";
  put(join(box.home, "prompts", name), "User skill guide");
  put(project, `\uFEFF${heading}\r\n`);
  const { review } = fixtureSkills();
  fake.script({ chunks: ["Hi."] });
  expect((await box.run(RUN, "hello\n", env)).code).toBe(0);
  const wire = systemOf(fake.requests[0]!);
  expect(wire).toContain(`\n${heading}\n- review: Review a change for bugs (${review})`);
  expect(wire).not.toContain("User skill guide");
  const recorded = start(box.records()[0]!);
  expect(recorded.prompts[name]).toBe(project);
  expect(recorded.projectFiles).toContain(`.quartermaster/prompts/${name}`);
  const spans = recorded.promptProvenance.system;
  const headingSpan = spans.find((span: any) => span.kind === "skills_heading");
  const catalogueSpan = spans.find((span: any) => span.kind === "skills_catalogue");
  expect(headingSpan.source).toBe(project);
  expect(wire.slice(headingSpan.start, headingSpan.end)).toBe(`\n${heading}`);
  expect(catalogueSpan.source).toBe("Discovered skills");
  expect(catalogueSpan.start).toBe(headingSpan.end);
  expect(wire.slice(catalogueSpan.start, catalogueSpan.end)).toStartWith("\n- review:");
});

test("with no skills the system prompt has no skills line even with an override", async () => {
  const name = "SKILLS-HEADING.md";
  put(join(box.work, ".quartermaster", "prompts", name), "Unused skill guide");
  fake.script({ chunks: ["Hi."] });
  expect((await box.run(RUN, "hello\n", env)).code).toBe(0);
  expect(systemOf(fake.requests[0]!)).not.toContain("Skills");
  expect(systemOf(fake.requests[0]!)).not.toContain("Unused skill guide");
  const recorded = start(box.records()[0]!);
  expect(recorded.skills).toEqual([]);
  expect(recorded.prompts[name]).toBeUndefined();
  expect(recorded.projectFiles).not.toContain(`.quartermaster/prompts/${name}`);
  expect(recorded.promptProvenance.system.some((span: any) => span.kind === "skills_heading")).toBe(false);
});

test("read reaches a user skill's files outside the session's folder, and nothing beside the skills folder", async () => {
  fixtureSkills();
  const notes = join(box.agents, "skills", "explain", "notes.md");
  const beside = join(box.agents, "secrets.txt");
  put(beside, "not for the model\n");
  // A path that starts inside the skill's folder and climbs out of it.
  const climbing = join(box.agents, "skills", "explain", "..", "..", "secrets.txt");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_1", name: "read", input: { path: notes } } },
    { chunks: [], toolUse: { id: "toolu_2", name: "read", input: { path: beside } } },
    { chunks: [], toolUse: { id: "toolu_3", name: "read", input: { path: climbing } } },
    { chunks: ["Done."] },
  );

  const result = await box.run(RUN, "read the notes\n", env);

  expect(result.code).toBe(0);
  const results = box.records()[0]!.filter((e) => e.type === "tool_result").map((e: any) => ({
    text: e.message.content.map((c: any) => c.text).join(""),
    isError: e.message.isError,
  }));
  expect(results[0]).toEqual({ text: "the explain skill's notes\n", isError: false });
  expect(results[1]!.isError).toBe(true);
  expect(results[1]!.text).toContain("is outside the session's folder");
  expect(results[2]!.isError).toBe(true);
});

test("/name args in qm run sends the skill's body with the arguments, recorded with what was typed and the skill's source and hash", async () => {
  const paths = fixtureSkills();
  fake.script({ chunks: ["Reviewed."] }, { chunks: ["Committed."] }, { chunks: ["Ended?"] });

  const result = await box.run(RUN, '/review src/app.ts "error handling"\n/commit fix the parser\n/end\n', env);

  expect(result.code).toBe(0);
  expect(lastUserText(fake.requests[0]!)).toBe("Review src/app.ts, looking for error handling.");
  // A body with no placeholder gets the arguments as the request; a command-only skill is still a command.
  expect(lastUserText(fake.requests[1]!)).toBe("Write a commit message for the staged change.\n\nUser request: fix the parser");
  // `/end` is no command in qm run, and a skill of that name is not one either: it goes as typed.
  expect(lastUserText(fake.requests[2]!)).toBe("/end");

  const messages = box.records()[0]!.filter((e) => e.type === "user_message") as any[];
  expect(messages[0]).toMatchObject({
    typed: '/review src/app.ts "error handling"',
    skill: { name: "review", source: paths.review, hash: sha256(paths.review) },
  });
  expect(messages[1]).toMatchObject({ typed: "/commit fix the parser", skill: { name: "commit", source: paths.commit } });
  expect(messages[2].skill).toBeUndefined();
  expect(messages[2].typed).toBeUndefined();
});

test("the composer offers every skill as a command with its argument hint, built-ins first and winning a clash; running one starts a turn", async () => {
  const paths = fixtureSkills();
  fake.script({ chunks: ["Reviewed."] });
  core = await serve(box, env);
  const post = (path: string, body: unknown = {}) =>
    core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const created = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = (await created.json()) as any;

  const { commands } = (await (await core.api(`/api/sessions/${id}/commands`)).json()) as any;
  expect(commands.map((c: any) => c.name)).toEqual(["handoff", "end", "refresh-skills", "verify", "workflow", "retro", "review", "deploy", "commit", "explain"]);
  expect(commands.find((c: any) => c.name === "review")).toEqual({
    name: "review",
    description: "Review a change for bugs",
    argument: "<file> [focus]",
    startsTurn: true,
    whileBusy: false,
    sendsMessage: true,
  });
  expect(commands.find((c: any) => c.name === "deploy").argument).toBe("");

  const ran = await post(`/api/sessions/${id}/commands/review`, { argument: "src/app.ts" });
  expect(ran.status).toBe(202);
  expect(await ran.json()).toEqual({ turn: "started" });
  for (let i = 0; i < 1500 && fake.requests.length < 1; i++) await Bun.sleep(10);
  expect(lastUserText(fake.requests[0]!)).toBe("Review src/app.ts, looking for anything wrong.");
  let message: any;
  for (let i = 0; i < 1500 && !message; i++) {
    message = box.records()[0]?.find((e) => e.type === "user_message");
    if (!message) await Bun.sleep(10);
  }
  expect(message).toMatchObject({ typed: "/review src/app.ts", skill: { name: "review", source: paths.review, hash: sha256(paths.review) } });
});

test("continued refresh restores empty custom slots and removes their lines again", async () => {
  const template = join(box.home, "prompts", "SYSTEM.md");
  put(template, "Fixed instructions.\nAvailable: {{skills}}");
  put(join(box.home, "APPEND_SYSTEM.md"), "Extra: {{skills}}");
  core = await serve(box, env);
  const post = (path: string, body: unknown = {}) => core!.api(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const created = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = await created.json() as { id: string };
  const base = "/api/sessions/" + id;
  const refresh = () => post(base + "/commands/refresh-skills");
  put(join(box.home, "skills", "fresh", "SKILL.md"), "---\nname: fresh\ndescription: New skill\n---\nBody");
  expect((await refresh()).ok).toBe(true);
  expect((await post(base + "/end")).ok).toBe(true);
  put(template, "Changed instructions.");
  expect((await post(base + "/continue")).ok).toBe(true);
  expect((await refresh()).ok).toBe(true);
  const reports = () => box.records()[0]!.filter(e => e.type === "skills_refreshed");
  const [first, second] = reports();
  expect(second!.systemPrompt).toEqual(first!.systemPrompt);
  expect(String(second!.systemPrompt).match(/fresh: New skill/g)).toHaveLength(2);
  put(join(box.home, "config.json"), JSON.stringify({ skills: { off: ["fresh"] } }));
  expect((await refresh()).ok).toBe(true);
  expect(reports().at(-1)!.systemPrompt).toBe("Fixed instructions.");
  expect(fake.requests).toHaveLength(0);
}, 30000);

test("a continued session keeps the refreshed catalog, not a later edit to the skill", async () => {
  const heading = join(box.home, "prompts", "SKILLS-HEADING.md");
  put(heading, "Original heading");
  core = await serve(box, env);
  const post = (path: string, body: unknown = {}) => core!.api(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const created = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = await created.json() as { id: string };
  put(heading, "Changed heading");
  const path = join(box.home, "skills", "fresh", "SKILL.md");
  put(path, "---\nname: fresh\ndescription: At refresh\n---\nBody");
  expect((await post(`/api/sessions/${id}/commands/refresh-skills`)).ok).toBe(true);
  expect((await post(`/api/sessions/${id}/end`)).ok).toBe(true);
  put(path, "---\nname: fresh\ndescription: After refresh\n---\nBody");
  fake.script({ chunks: ["Hello."] });
  expect((await box.run(["run", "--continue", id], "hello\n", env)).code).toBe(0);
  expect(systemOf(fake.requests[0]!)).toContain("fresh: At refresh");
  expect(systemOf(fake.requests[0]!)).toContain("Original heading");
  expect(start(box.records()[0]!).systemPrompt).not.toContain("fresh: At refresh");
}, 30000);

test("a continued session's read still reaches the skills its record lists", async () => {
  fixtureSkills();
  const notes = join(box.agents, "skills", "explain", "notes.md");
  fake.script({ chunks: ["Hi."] }, { chunks: [], toolUse: { id: "toolu_1", name: "read", input: { path: notes } } }, { chunks: ["Done."] });
  expect((await box.run(RUN, "hello\n", env)).code).toBe(0);
  const id = start(box.records()[0]!).sessionId;

  const result = await box.run(["run", "--continue", id], "read the notes\n", env);

  expect(result.code).toBe(0);
  const read = box.records()[0]!.find((e) => e.type === "tool_result") as any;
  expect(read.message.isError).toBe(false);
  expect(read.message.content[0].text).toBe("the explain skill's notes\n");
});

test("an extension's command wins a name clash with a skill, with a warning (ticket 01 with ticket 06)", async () => {
  cpSync(join(import.meta.dir, "fixtures", "extensions", "user", "greet.ts"), join(box.home, "extensions", "greet.ts"));
  const hello = join(box.work, ".agents", "skills", "hello", "SKILL.md");
  put(hello, "---\nname: hello\ndescription: A skill named like the greet extension's command\n---\n\nNever a command.\n");
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "/hello there\nhi\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).toContain(`the skill hello (${hello}) is not a command: /hello is already one`);
  // `/hello` ran the extension's command, which sends nothing; only "hi" went to the model.
  expect(result.stdout).toContain("Hello, there, from session");
  expect(fake.requests).toHaveLength(1);
  expect(lastUserText(fake.requests[0]!)).toBe("hi");
  // The model is still told of the skill: only its command is shadowed.
  expect(systemOf(fake.requests[0]!)).toContain(`- hello: A skill named like the greet extension's command (${hello})`);
});
