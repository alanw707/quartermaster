import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox } from "./harness.ts";
import { writeSettings } from "../src/settings.ts";

/**
 * Layered settings and project files (daily-driver ticket 01): built-in
 * defaults, then `QM_HOME/config.json`, then the session folder's
 * `.quartermaster/config.json`, the later winning key by key. Driven through
 * `qm run` and `qm config` over pipes and `qm serve` over HTTP.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 in prices/anthropic.json: $3 input, $15 output per million tokens; 200,000-token limit.
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

const userConfig = () => join(box.home, "config.json");
const projectConfig = () => join(box.work, ".quartermaster", "config.json");
const writeUser = (config: unknown) => writeFileSync(userConfig(), JSON.stringify(config));
function writeProject(config: unknown) {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(projectConfig(), typeof config === "string" ? config : JSON.stringify(config));
}
const start = () => box.records()[0]!.find((e) => e.type === "session_start") as any;
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** `qm config`'s lines, as `key -> "value (source)"`. */
async function settingLines(): Promise<Record<string, string>> {
  const result = await box.run(["config"]);
  expect(result.code).toBe(0);
  const lines: Record<string, string> = {};
  // The settings come first, up to the first blank line.
  for (const line of result.stdout.split("\n\n")[0]!.split("\n")) {
    const match = /^(\S+)\s+(.+)  \((default|user|project)\)$/.exec(line.trimEnd());
    if (match) lines[match[1]!] = `${match[2]} (${match[3]})`;
  }
  return lines;
}

// ------------------------------------------------------------------ layers

test("with no config files every setting is its default, and says so", async () => {
  const lines = await settingLines();

  expect(lines).toMatchObject({
    provider: "null (default)",
    model: "null (default)",
    permissionLevel: `"yolo" (default)`,
    shell: `"powershell" (default)`,
    "tools.read": "true (default)",
    "tools.shell": "true (default)",
    "warnings.turnCost": `{"USD":0.5,"credits":50} (default)`,
    "warnings.contextShare": "0.8 (default)",
    contextCap: "0.9 (default)",
    "handoff.contextShare": "0.5 (default)",
    "handoff.autoContinue": "true (default)",
    "handoff.autoContinueLimit": "10 (default)",
    summarisers: "[] (default)",
    "retro.auto": `"end" (default)`,
    "retro.minTurns": "5 (default)",
    "retro.autoApply": "false (default)",
  });
});

test("a user value overrides the default, and a project value the user's, key by key, nested objects merging", async () => {
  writeUser({
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    shell: "bash",
    tools: { shell: false },
    handoff: { contextShare: 0.6, autoContinue: true },
  });
  writeProject({
    model: "claude-opus-4-1",
    tools: { write: false },
    handoff: { autoContinue: false },
    warnings: { turnCost: { credits: 1 } },
  });

  const lines = await settingLines();

  expect(lines).toMatchObject({
    provider: `"anthropic" (user)`,
    model: `"claude-opus-4-1" (project)`,
    permissionLevel: `"yolo" (default)`,
    shell: `"bash" (user)`,
    "tools.read": "true (default)",
    "tools.write": "false (project)",
    "tools.shell": "false (user)",
    // Nested objects merge: the project's autoContinue, the user's contextShare.
    "handoff.contextShare": "0.6 (user)",
    "handoff.autoContinue": "false (project)",
    "handoff.autoContinueLimit": "10 (default)",
    // A map of amounts is one value, replaced whole: the default's USD is gone.
    "warnings.turnCost": `{"credits":1} (project)`,
    "warnings.contextShare": "0.8 (default)",
  });
});

test("qm run takes the default provider and model from the settings when the flags are left out", async () => {
  writeUser({ provider: "anthropic", model: "claude-sonnet-4-5" });
  fake.script({ chunks: ["From settings."] });

  const result = await box.run(["run"], "hello\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("From settings.");
  expect(start()).toMatchObject({ provider: "anthropic", model: "claude-sonnet-4-5" });
  expect(fake.requests[0]!.json.model).toBe("claude-sonnet-4-5");
});

test("a new worktree's setup command is a project setting, shown by qm config with its source, and checked", async () => {
  expect(await settingLines()).toMatchObject({ "worktrees.setup": "null (default)", "worktrees.setupTimeoutSeconds": "600 (default)" });
  writeProject({ worktrees: { setup: "bun install --frozen-lockfile" } });
  expect(await settingLines()).toMatchObject({ "worktrees.setup": `"bun install --frozen-lockfile" (project)`, "worktrees.setupTimeoutSeconds": "600 (default)" });
  writeProject({ worktrees: { setup: "  " } });
  const result = await box.run(["config"]);
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(`has a "worktrees.setup" that is not a command line`);
});

test("a project's default model overrides the user's, and a flag overrides both", async () => {
  writeUser({ provider: "anthropic", model: "claude-opus-4-1" });
  writeProject({ model: "claude-sonnet-4-5" });
  fake.script({ chunks: ["A."] }, { chunks: ["B."] });

  const fromProject = await box.run(["run"], "one\n", env);
  expect(fromProject.code).toBe(0);
  expect(fake.requests[0]!.json.model).toBe("claude-sonnet-4-5");

  const fromFlag = await box.run(["run", "--model", "claude-opus-4-1"], "two\n", env);
  expect(fromFlag.code).toBe(0);
  expect(fake.requests[1]!.json.model).toBe("claude-opus-4-1");
});

test("a provider named by flag does not take another provider's default model", async () => {
  writeUser({ provider: "copilot", model: "gpt-4.1" });

  const result = await box.run(["run", "--provider", "anthropic"], "hello\n", env);

  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(`name a model with --model, or set "model" in ${userConfig()}`);
  expect(box.records()).toHaveLength(0);
});

test("with no flags and no settings, qm run asks for a provider", async () => {
  const result = await box.run(["run"], "hello\n", env);

  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(`name a provider with --provider, or set "provider" in ${userConfig()}`);
  expect(box.records()).toHaveLength(0);
});

test("the permission level comes from the settings when --permissions is left out, and the flag wins", async () => {
  // From the user's settings: a project may lower the level, never raise it (settings-project-trust.test.ts).
  writeUser({ permissionLevel: "allow-edits" });
  fake.script({ chunks: ["A."] }, { chunks: ["B."] });

  await box.run(RUN, "one\n", env);
  expect(start().permissionLevel).toBe("allow-edits");
  const [firstFile] = box.recordFiles();

  await box.run([...RUN, "--permissions", "ask"], "two\n", env);
  // Two sessions in the same second sort by a random suffix: find the new one by its file.
  const second = box.records()[box.recordFiles().findIndex((file) => file !== firstFile)]!.find((e) => e.type === "session_start") as any;
  expect(second.permissionLevel).toBe("ask");
});

test("a project's warnings and Handoff settings apply over the user's", async () => {
  writeUser({ contextCap: 1, warnings: { contextShare: 0.9 }, handoff: { contextShare: null } });
  writeProject({ warnings: { contextShare: 0.5 } });
  // 101,000 of 200,000 is 50.5%: past the project's 50%, under the user's 90%.
  fake.script({ chunks: ["A."], usage: { input: 100_000, output: 1000 } });

  const result = await box.run(RUN, "one\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("warning: turn 1 context is 101,000 of 200,000 tokens (50.5%), past the 50% threshold. Time to wrap up this session.");
});

// ------------------------------------------------------------ unknown keys

test("an unknown key is kept and warned about once, naming the file", async () => {
  writeUser({ colour: "blue", handoff: { autoContinu: true } });
  fake.script({ chunks: ["A."] }, { chunks: ["B."] });

  const result = await box.run(RUN, "one\ntwo\n", env);

  expect(result.code).toBe(0);
  const warning = `qm: warning: the config file ${userConfig()} has settings Quartermaster does not know, kept and with no effect: "colour", "handoff.autoContinu"\n`;
  expect(result.stderr).toContain(warning);
  expect(result.stderr.split(warning)).toHaveLength(2);

  // Kept: qm config lists them with their values.
  const config = await box.run(["config"]);
  expect(config.stdout).toContain(`colour  "blue"  (user)`);
  expect(config.stdout).toContain(`handoff.autoContinu  true  (user)`);
  expect(config.stdout).toMatch(/^handoff\.autoContinue\s+true  \(default\)$/m);
});

// --------------------------------------------------------- malformed files

test("a malformed project file is an error naming the file and the position, and no session starts", async () => {
  writeProject(`{\n  "provider": "anthropic",,\n  "model": "x"\n}\n`);

  const result = await box.run(RUN, "one\n", env);

  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(`qm: the config file ${projectConfig()} is not valid JSON at line 2, column 27: expected a key in double quotes, found ","`);
  expect(fake.requests).toHaveLength(0);
  expect(box.records()).toHaveLength(0);
});

test("a setting of the wrong kind in the project file is refused, naming that file", async () => {
  writeUser({ handoff: { autoContinueLimit: 2 } });
  writeProject({ handoff: { autoContinueLimit: 0 } });

  const result = await box.run(RUN, "one\n", env);

  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(`qm: the config file ${projectConfig()} has a "handoff.autoContinueLimit" that is not a whole number above zero`);
  expect(box.records()).toHaveLength(0);
});

test("a config file that is JSON but not an object is refused", async () => {
  writeUser([1, 2]);

  const result = await box.run(["config"]);

  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(`qm: the config file ${userConfig()} is not a JSON object of settings`);
});

// ----------------------------------------------------------- project files

test("session_start lists no project files, and qm run says nothing, when the folder has no .quartermaster", async () => {
  writeUser({ provider: "anthropic", model: "claude-sonnet-4-5" });
  fake.script({ chunks: ["A."] });

  const result = await box.run(["run"], "one\n", env);

  expect(result.code).toBe(0);
  expect(start().projectFiles).toEqual([]);
  expect(result.stderr).not.toContain("Project files");
});

test("a project's config file always applies, is listed in session_start, and qm run says so in one line", async () => {
  writeProject({ handoff: { autoContinue: true } });
  fake.script({ chunks: ["A."] }, { chunks: ["B."] });

  const result = await box.run(RUN, "one\ntwo\n", env);

  expect(result.code).toBe(0);
  expect(start().projectFiles).toEqual([".quartermaster/config.json"]);
  const line = "Project files: .quartermaster/config.json\n";
  expect(result.stderr).toContain(line);
  expect(result.stderr.split(line)).toHaveLength(2);
  // Said with the session's header, before the first turn.
  expect(result.stderr.indexOf(line)).toBeLessThan(result.stderr.indexOf("turn 1 tokens"));

  // Every request still rebuilds from the record and verifies (ADR-0003).
  const sessionId = start().sessionId;
  for (const [i, received] of fake.requests.entries()) {
    const reprinted = await box.run(["request", sessionId, String(i + 1)]);
    expect(reprinted.stderr).toContain("Verified");
    expect(sha256(reprinted.stdout)).toBe(sha256(received.bytes));
  }
});

test("a session in the Quartermaster home itself reads the user's file once, as the user's", async () => {
  // QM_HOME's own folder holds config.json, not .quartermaster/config.json, so point
  // the home at the work folder's .quartermaster: the project file is then the user's.
  writeProject({ model: "claude-sonnet-4-5" });
  const result = await box.run(["config"], "", { QM_HOME: join(box.work, ".quartermaster") });

  expect(result.stdout).toMatch(/^model\s+"claude-sonnet-4-5"  \(user\)$/m);
});

// ------------------------------------------------------------------ qm serve

test("qm serve: a session started in a folder with project files lists them in its record and uses their settings", async () => {
  writeProject({ warnings: { contextShare: 0.5 } });
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  try {
    const response = await core.api("/api/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
    });
    expect(response.status).toBe(201);
    expect(start().projectFiles).toEqual([".quartermaster/config.json"]);
  } finally {
    await core.stop();
  }
});

test("qm serve: a malformed project file refuses the session with 400, naming the file", async () => {
  writeProject("{ not json");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  try {
    const response = await core.api("/api/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
    });
    expect(response.status).toBe(400);
    const body: any = await response.json();
    expect(body.file).toBe(projectConfig());
    expect(body.error).toContain(`the config file ${projectConfig()} is not valid JSON at line 1, column 3`);
    expect(box.records()).toHaveLength(0);
  } finally {
    await core.stop();
  }
});

test("a project may tighten a user hard budget but cannot replace it with a weaker budget", async () => {
  writeUser({ budgets: { day: { amount: 5, unit: "USD", hard: true } } });
  for (const day of [null, { amount: 3, unit: "USD" }, { amount: 6, unit: "USD", hard: true }, { amount: 4, unit: "credits", hard: true }]) {
    writeProject({ budgets: { day } });
    expect((await settingLines())["budgets.day"]).toContain("(user)");
  }
  writeProject({ budgets: { day: { amount: 3, unit: "USD", hard: true } } });
  expect((await settingLines())["budgets.day"]).toContain("(project)");
});

test("a setting is kept while another program is reading the file", async () => {
  const file = join(box.home, "busy.json");
  writeFileSync(file, "{}\n");
  // Windows refuses to replace a file while it is open, as a virus scanner has it for a moment.
  const reader = Bun.spawn([process.execPath, "-e", `const fs = require("node:fs"); const fd = fs.openSync(process.argv[1], "r"); console.log("open"); setTimeout(() => fs.closeSync(fd), 150);`, file], { stdout: "pipe" });
  try {
    await reader.stdout.getReader().read();
    writeSettings(file, [["desktop.zoom", 2]]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ desktop: { zoom: 2 } });
  } finally {
    await reader.exited;
  }
});
