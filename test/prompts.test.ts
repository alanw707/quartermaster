import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { release, version } from "node:os";
import { dirname, join } from "node:path";
import { readEvents, type SessionEvent } from "../src/record.ts";
import { rebuildRequest, requestEvents } from "../src/requests.ts";
import { contextOverflow, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { BUILTIN_HANDOFF_INSTRUCTION, sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/** Prompt precedence and wire format (ADR-0012). */
const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

/** The system prompt every session sent before prompt files. */
const OLD_SYSTEM_PROMPT = "You are Quartermaster, a coding agent working in the user's project folder. Be concise.";
/**
 * Hashes taken before the texts moved to `prompts/`, from the first request of
 * a session saying "hello" to claude-sonnet-4-5: the whole body, and its tool definitions.
 */
const OLD_FIRST_REQUEST_HASH = "cc3b9a722c5a5ebcff6d9e8b6680faaff56300997471f1a3a4614d517a7ac5d6";
const OLD_TOOLS_HASH = "61f275bfcacbcf35c400f36477927f68f132ae22d8affb27160202eb16a2917b";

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

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const userPrompt = (name: string) => join(box.home, "prompts", name);
const projectPrompt = (name: string) => join(box.work, ".quartermaster", "prompts", name);
const start = (events: SessionEvent[]) => events.find((e) => e.type === "session_start") as any;
const systemOf = (request: { json: any }) => request.json.system.map((block: any) => block.text).join("");
const descriptionOf = (request: { json: any }, tool: string) => request.json.tools.find((t: any) => t.name === tool).description;

/**
 * Today's date as `qm` sees it: in the machine's own time zone. Asked of a
 * child process, since `bun test` runs the tests themselves in UTC.
 */
function localDate(): string {
  const script = "const d = new Date(); console.log([d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'))";
  const env = { ...process.env };
  delete env.TZ;
  return Bun.spawnSync([process.execPath, "-e", script], { env }).stdout.toString().trim();
}

function environmentBlock(cwd: string): string {
  const date = localDate();
  // The shell's label, from the `shell` setting (PowerShell by default).
  const shell = "PowerShell";
  return ["Environment:", `- OS: ${version()} (${release()})`, `- Shell: ${shell}`, `- Folder: ${cwd}`, `- Date: ${date}`].join("\n");
}

/** `{{instructions}}` for these files, as the prompt holds them. */
const instructionsFor = (paths: string[]) =>
  paths.map((path) => `# Instructions from ${path}\n\n${readFileSync(path, "utf8").replace(/\r\n/g, "\n").trim()}`).join("\n\n");

/** Every request of a record rebuilt from the record alone and verified against the hash of the bytes sent. */
function expectEveryRequestVerifies(events: SessionEvent[]) {
  const requests = requestEvents(events);
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    const rebuilt = rebuildRequest(events, request.index as number);
    if (!rebuilt.ok) throw new Error(`request ${request.index} does not verify: ${rebuilt.reason}`);
  }
}

test("default requests include the persona, operating rules and current environment", async () => {
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ thinking: "off" }));
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(0);
  const [request] = fake.requests;
  const events = box.records()[0]!;
  // Folders above the sandbox may hold instruction files of their own; whatever they are, they come last.
  const instructionFiles: string[] = start(events).instructionFiles;
  const instructions = instructionsFor(instructionFiles);
  const persona = readFileSync(join(import.meta.dir, "../prompts/PERSONA.md"), "utf8").trim().replaceAll("\r\n", "\n");
  const expected = [`You are an autonomous coding agent. Read files before editing; prefer targeted edits over full rewrites. Solve the root problem end-to-end without scope creep. Verify changes with builds or tests using quiet flags. Ask before destructive commands. Honor all explicit approval requirements.\n\nOS: ${version()} (${release()}) | Shell: PowerShell | Date: ${localDate()}\nRepo: ${box.work}\n\n${persona}`, instructions].filter(Boolean).join("\n");
  expect(systemOf(request!)).toBe(expected);

  // The four tools there were then are byte for byte what they were. Ticket 03 added grep, find
  // and ls after them, so the provider's cache marker, then
  // on shell, is now on the last tool (the task list's, ticket 07): put it back.
  const tools = request!.json.tools;
  expect(tools.map((t: any) => t.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"]);
  const oldTools = tools.slice(0, 4).map(({ cache_control: _, ...tool }: any) => tool);
  oldTools[3].cache_control = { type: "ephemeral" };
  // The shell tool has since gained a timeout, in its parameters and its description, head and tail (milestone seven), and a summary (ADR-0034): taken out, it is the old one.
  expect(Object.keys(oldTools[3].input_schema.properties)).toEqual(["command", "summary", "timeout", "head", "tail"]);
  delete oldTools[3].input_schema.properties.summary;
  expect(oldTools[3].input_schema.required).toEqual(["command", "summary"]);
  oldTools[3].input_schema.required = ["command"];
  delete oldTools[3].input_schema.properties.head;
  delete oldTools[3].input_schema.properties.tail;
  // And read a range (milestone seven, ticket 06).
  expect(Object.keys(oldTools[0].input_schema.properties)).toEqual(["path", "offset", "limit"]);
  delete oldTools[0].input_schema.properties.offset;
  delete oldTools[0].input_schema.properties.limit;
  expect(oldTools[3].description).toContain("its timeout (120 seconds unless the call gives another)");
  delete oldTools[3].input_schema.properties.timeout;
  oldTools[3].description = "Run a command in PowerShell in the session's folder and return its output and exit code.";
  // write and edit now ask the model to read a file first (the stale-file guard, milestone eight): taken out, they are the old ones.
  expect(oldTools[1].description).toEndWith(" Read a file before replacing it.");
  expect(oldTools[2].description).toEndWith(" Read the file first.");
  oldTools[1].description = "Create a file in the session's folder, or replace its whole content.";
  oldTools[2].description = "Replace one piece of text in an existing file in the session's folder.";
  expect(sha256(JSON.stringify(oldTools))).toBe(OLD_TOOLS_HASH);
  // And the whole request, with the old system prompt and those four tools, hashes as the old one did.
  const body = request!.json;
  body.system[0].text = OLD_SYSTEM_PROMPT;
  body.tools = oldTools;
  expect(sha256(JSON.stringify(body))).toBe(OLD_FIRST_REQUEST_HASH);

  expect(start(events)).toMatchObject({
    systemPrompt: expected,
    prompts: {
      "SYSTEM.md": "builtin",
      "HANDOFF.md": "builtin",
      "HANDOFF-RULES.md": "builtin",
      "tools/read.md": "builtin",
      "tools/write.md": "builtin",
      "tools/edit.md": "builtin",
      "tools/shell.md": "builtin",
      "tools/grep.md": "builtin",
      "tools/find.md": "builtin",
      "tools/ls.md": "builtin",
      "tools/job.md": "builtin",
    },
    appendSystem: [],
    projectFiles: [],
  });
  expect(result.stderr).not.toContain("Project files:");
  expectEveryRequestVerifies(events);
});

// ------------------------------------------------------------------ layers

test("a user prompt file replaces the built-in, a project one replaces the user's, and each source is recorded", async () => {
  write(userPrompt("SYSTEM.md"), "User system prompt.\n");
  write(userPrompt("tools/read.md"), "User read description.\n");
  write(userPrompt("tools/shell.md"), "User shell description.");
  write(projectPrompt("tools/shell.md"), "Project shell description, in {{shell}}.\r\n");
  write(projectPrompt("HANDOFF.md"), "Project drafting instruction.");
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(0);
  const [request] = fake.requests;
  expect(systemOf(request!)).toBe("User system prompt.");
  expect(descriptionOf(request!, "read")).toBe("User read description.");
  // A project file wins over the user's, its {{shell}} filled; its Windows line ending is not sent.
  expect(descriptionOf(request!, "shell")).toBe("Project shell description, in PowerShell.");
  expect(descriptionOf(request!, "write")).toStartWith("Create a file in the session's folder, or replace its whole content.");

  const events = box.records()[0]!;
  expect(start(events).prompts).toEqual({
    "SYSTEM.md": userPrompt("SYSTEM.md"),
    "HANDOFF.md": projectPrompt("HANDOFF.md"),
    "HANDOFF-RULES.md": "builtin",
    "tools/read.md": userPrompt("tools/read.md"),
    "tools/write.md": "builtin",
    "tools/edit.md": "builtin",
    "tools/shell.md": projectPrompt("tools/shell.md"),
    "tools/grep.md": "builtin",
    "tools/find.md": "builtin",
    "tools/ls.md": "builtin",
    "tools/job.md": "builtin",
    // The task list's (ticket 07), read by its built-in extension.
    "tools/tasks.md": "builtin",
    "tools/web_search.md": "builtin",
    "TASKS-REMINDER.md": "builtin",
    "TASKS-HANDOFF.md": "builtin",
    // The chief's `delegate` (milestone ten).
    "tools/delegate.md": "builtin",
  });
  // Project files always apply, and are listed and shown.
  expect(start(events).projectFiles).toEqual([".quartermaster/prompts/HANDOFF.md", ".quartermaster/prompts/tools/shell.md"]);
  expect(result.stderr).toContain("Project files: .quartermaster/prompts/HANDOFF.md, .quartermaster/prompts/tools/shell.md\n");
  expectEveryRequestVerifies(events);
});

test("a project SYSTEM.md replaces the user's", async () => {
  write(userPrompt("SYSTEM.md"), "User system prompt.");
  write(projectPrompt("SYSTEM.md"), "Project system prompt.");
  fake.script({ chunks: ["Hi."] });

  await box.run(RUN, "hello\n", env);

  expect(systemOf(fake.requests[0]!)).toBe("Project system prompt.");
  expect(start(box.records()[0]!).prompts["SYSTEM.md"]).toBe(projectPrompt("SYSTEM.md"));
});

test("APPEND_SYSTEM.md, the user's and then the project's, is added to the end of the system prompt", async () => {
  write(userPrompt("SYSTEM.md"), "Base prompt in {{cwd}}.");
  write(join(box.home, "APPEND_SYSTEM.md"), "User addition.\n");
  write(join(box.work, ".quartermaster", "APPEND_SYSTEM.md"), "Project addition on {{date}}.\n");
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(0);
  const date = environmentBlock(box.work).match(/Date: (.+)/)![1];
  expect(systemOf(fake.requests[0]!)).toBe(`Base prompt in ${box.work}.\n\nUser addition.\n\nProject addition on ${date}.`);
  const events = box.records()[0]!;
  expect(start(events).appendSystem).toEqual([join(box.home, "APPEND_SYSTEM.md"), join(box.work, ".quartermaster", "APPEND_SYSTEM.md")]);
  expect(start(events).projectFiles).toEqual([".quartermaster/APPEND_SYSTEM.md"]);
  expectEveryRequestVerifies(events);
});

// ------------------------------------------------------------ placeholders

test("placeholders are filled, the git branch is read from the repository, and an unknown one is left and warned about", async () => {
  const git = Bun.spawnSync(["git", "init", "-q", "-b", "feature/prompts"], { cwd: box.work });
  expect(git.exitCode).toBe(0);
  write(projectPrompt("SYSTEM.md"), "os={{os}}\nshell={{shell}}\ncwd={{cwd}}\ndate={{date}}\nbranch={{gitBranch}}\nodd={{colour}}\n[{{instructions}}]");
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(0);
  const facts = Object.fromEntries(environmentBlock(box.work).split("\n").slice(1).map((line) => line.slice(2).split(": ") as [string, string]));
  const events = box.records()[0]!;
  const instructions = instructionsFor(start(events).instructionFiles);
  expect(systemOf(fake.requests[0]!)).toBe(
    // With no instruction files, the `[{{instructions}}]` line is left out.
    `os=${facts.OS}\nshell=${facts.Shell}\ncwd=${box.work}\ndate=${facts.Date}\nbranch=feature/prompts\nodd={{colour}}` + (instructions ? `\n[${instructions}]` : ""),
  );
  expect(result.stderr).toContain(
    `qm: warning: the prompt file ${projectPrompt("SYSTEM.md")} has a placeholder Quartermaster does not know, left as written: {{colour}}\n`,
  );
});

test("outside a repository the git branch is empty, and a line whose placeholders are all empty is left out", async () => {
  write(userPrompt("SYSTEM.md"), "First.\nBranch: {{gitBranch}}\nLast.");
  fake.script({ chunks: ["Hi."] });

  await box.run(RUN, "hello\n", env);

  expect(systemOf(fake.requests[0]!)).toBe("First.\nLast.");
});

// ------------------------------------------------------------ instructions

test("AGENTS.md files go into the prompt in order, user first then root-most folder down, each headed by its path; CLAUDE.md only where there is no AGENTS.md", async () => {
  const root = dirname(box.work);
  const deep = join(box.work, "a", "b");
  mkdirSync(deep, { recursive: true });
  const global = join(box.agents, "AGENTS.md");
  write(join(root, ".github", "AGENTS.md"), "Not used: Copilot fallback.");
  write(global, "Global guardrails.");
  write(join(box.home, "AGENTS.md"), "User instructions.\n");
  write(join(root, "CLAUDE.md"), "Root Claude instructions.");
  write(join(box.work, "AGENTS.md"), "Work instructions.\r\nSecond line.\r\n");
  write(join(box.work, "CLAUDE.md"), "Not used: the folder has an AGENTS.md.");
  write(join(box.work, "a", "CLAUDE.md"), "A instructions.");
  write(join(deep, "AGENTS.md"), "Deepest instructions, with a {{cwd}} left alone.");
  fake.script({ chunks: ["Hi."] });

  core = await serve(box, env);
  const started = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: deep, permissionLevel: "ask" }),
  });
  expect(started.status).toBe(201);
  const { id } = (await started.json()) as { id: string };
  const sent = await core.api(`/api/sessions/${id}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "hello" }),
  });
  expect(sent.status).toBeLessThan(300);
  for (let i = 0; i < 500 && !box.records()[0]?.some((e) => e.type === "turn_usage"); i++) await Bun.sleep(10);

  const events = box.records()[0]!;
  const ours = [join(box.home, "AGENTS.md"), join(root, "CLAUDE.md"), join(box.work, "AGENTS.md"), join(box.work, "a", "CLAUDE.md"), join(deep, "AGENTS.md")];
  const listed: string[] = start(events).instructionFiles;
  expect(listed.slice(-4)).toEqual(ours.slice(1));
  const system = systemOf(fake.requests[0]!);
  expect(system).toEndWith(
    [
      `# Instructions from ${ours[1]}\n\nRoot Claude instructions.`,
      `# Instructions from ${ours[2]}\n\nWork instructions.\nSecond line.`,
      `# Instructions from ${ours[3]}\n\nA instructions.`,
      `# Instructions from ${ours[4]}\n\nDeepest instructions, with a {{cwd}} left alone.`,
    ].join("\n\n"),
  );
  expect(system).toContain(`# Instructions from ${global}\n\nGlobal guardrails.`);
  expect(system).not.toContain("Not used");
  expect(system).toContain(`Repo: ${deep}\n`);

  // The Inspector's system-prompt part names where the prompt came from.
  const inspection: any = await core.json(`/api/sessions/${id}/requests/1`);
  expect(inspection.promptSources).toEqual({ prompts: start(events).prompts, appendSystem: [], instructionFiles: listed });
  expectEveryRequestVerifies(events);
});

// ------------------------------------------------------------ fixed at start

test("editing prompt files during a running session changes none of its requests, its Handoff included", async () => {
  write(projectPrompt("SYSTEM.md"), "System as started.");
  write(projectPrompt("tools/read.md"), "Read as started.");
  write(projectPrompt("HANDOFF.md"), "Handoff instruction as started.");
  write(join(box.work, "AGENTS.md"), "Instructions as started.");
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] }, { chunks: ["## Goal\nDone."] });

  const child = box.spawn(RUN, env);
  // Wait for the session to start, then change every file it read.
  for (let i = 0; i < 1000 && !box.records()[0]?.some((e) => e.type === "session_start"); i++) await Bun.sleep(10);
  write(projectPrompt("SYSTEM.md"), "System changed. {{instructions}}");
  write(projectPrompt("tools/read.md"), "Read changed.");
  write(projectPrompt("HANDOFF.md"), "Handoff instruction changed.");
  write(join(box.work, "AGENTS.md"), "Instructions changed.");
  child.stdin.write("one\ntwo\n/handoff\nq\n");
  child.stdin.end();
  expect(await child.exited).toBe(0);

  expect(fake.requests).toHaveLength(3);
  for (const request of fake.requests) {
    expect(systemOf(request)).toBe("System as started.");
    expect(descriptionOf(request, "read")).toBe("Read as started.");
  }
  const drafting = fake.requests[2]!.json.messages.at(-1).content.map((part: any) => part.text).join("");
  expect(drafting).toBe("Handoff instruction as started.");

  const events = box.records()[0]!;
  const instruction = { source: projectPrompt("HANDOFF.md"), hash: "sha256:" + sha256("Handoff instruction as started.") };
  expect(events.find((e) => e.type === "user_message" && e.writtenBy === "quartermaster")).toMatchObject({ purpose: "handoff", instruction });
  expect(events.find((e) => e.type === "handoff")).toMatchObject({ drafted: "model", instruction });
  expectEveryRequestVerifies(events);
});

test("a continued session sends its recorded system fragments and tool descriptions, whatever the prompt files say now", async () => {
  write(userPrompt("PERSONA.md"), "User role.");
  write(projectPrompt("PERSONA.md"), "Project role as started. 🧰 {{cwd}}");
  write(join(box.work, "AGENTS.md"), "Rules as started.");
  write(projectPrompt("tools/shell.md"), "Shell as started, in {{shell}}.");
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] });
  expect((await box.run(RUN, "one\n", env)).code).toBe(0);
  const beginning = start(box.records()[0]!);
  const id = String(beginning.sessionId);
  const role = "Project role as started. 🧰 {{cwd}}";
  expect(beginning.prompts["PERSONA.md"]).toBe(projectPrompt("PERSONA.md"));
  // The persona follows the built-in role, rules and environment; its span starts at the blank line before it.
  const at = beginning.systemPrompt.indexOf(`\n\n${role}\n`) + 2;
  expect(beginning.systemPrompt).toStartWith("You are an autonomous coding agent.");
  expect(at).toBeGreaterThan(2);
  expect(beginning.systemPrompt).toContain("Rules as started.");
  expect(beginning.promptProvenance.system[1]).toEqual({ start: at - 2, end: at + role.length, kind: "persona", source: projectPrompt("PERSONA.md") });

  write(projectPrompt("SYSTEM.md"), "System changed.");
  write(projectPrompt("PERSONA.md"), "Role changed.");
  write(projectPrompt("tools/shell.md"), "Shell changed.");
  write(join(box.work, "AGENTS.md"), "New instructions.");
  expect((await box.run(["run", "--continue", id], "two\n", env)).code).toBe(0);

  expect(fake.requests).toHaveLength(2);
  for (const request of fake.requests) {
    expect(request.json.system).toEqual(fake.requests[0]!.json.system);
    expect(systemOf(request)).toBe(beginning.systemPrompt);
    expect(descriptionOf(request, "shell")).toBe("Shell as started, in PowerShell.");
  }
  expect(JSON.stringify(fake.requests[1]!.json.tools)).toBe(JSON.stringify(fake.requests[0]!.json.tools));
  expectEveryRequestVerifies(box.records()[0]!);
});

// ------------------------------------------------------------ Handoffs

test("a rule-built Handoff follows HANDOFF-RULES.md, and records the template it was built from", async () => {
  const template = "# Carry on\nGoal: {{goal}}\nLast reply: {{doneSoFar}}\nFiles:\n{{files}}\nUnknown: {{who}}";
  write(userPrompt("HANDOFF-RULES.md"), template);
  fake.script({ chunks: ["Looked."] }, contextOverflow());

  const result = await box.run(RUN, "look around\n/handoff\nq\n", env);

  expect(result.code).toBe(0);
  // {{files}} is empty, so its line is left out; the unknown one stays as written, and was warned about at start.
  const text = "# Carry on\nGoal: look around\nLast reply: Looked.\nFiles:\nUnknown: {{who}}";
  expect(result.stdout).toContain(`--- Handoff (rule-built) ---\n${text}\n---`);
  expect(result.stderr).toContain(`the prompt file ${userPrompt("HANDOFF-RULES.md")} has a placeholder Quartermaster does not know, left as written: {{who}}`);
  const handoff = box.records()[0]!.find((e) => e.type === "handoff");
  expect(handoff).toMatchObject({
    text,
    drafted: "rules",
    instruction: BUILTIN_HANDOFF_INSTRUCTION,
    template: { source: userPrompt("HANDOFF-RULES.md"), hash: "sha256:" + sha256(template) },
  });
});

test("a record from before prompt files still reads: its Handoff names the instruction's version, and its requests verify", async () => {
  fake.script({ chunks: ["Hi."] }, { chunks: ["## Goal\nDone."] });
  await box.run(RUN, "hello\n/handoff\nq\n", env);
  const [file] = box.recordFiles();
  // Make the record as an older qm wrote it: no prompt sources, and the instruction by version.
  const old = readFileSync(file!, "utf8")
    .split("\n")
    .map((line) => {
      if (!line) return line;
      const event = JSON.parse(line);
      if (event.type === "session_start") for (const key of ["prompts", "appendSystem", "instructionFiles", "settings"]) delete event[key];
      if (event.instruction) {
        delete event.instruction;
        event.instructionVersion = 1;
      }
      return JSON.stringify(event);
    })
    .join("\n");
  writeFileSync(file!, old);
  expect(existsSync(file!)).toBe(true);

  core = await serve(box, env);
  const id = String(start(readEvents(file!)).sessionId);
  const handoff: any = await core.json(`/api/sessions/${id}/handoff`);
  expect(handoff.handoff ?? handoff).toMatchObject({ text: "## Goal\nDone.", drafted: "model", instruction: { version: 1 } });
  const inspection: any = await core.json(`/api/sessions/${id}/requests/1`);
  expect(inspection.verified).toBe(true);
  expect(inspection.promptSources).toBeNull();
  expectEveryRequestVerifies(readEvents(file!));
});
