import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findGitBash } from "../src/tools/git-bash.ts";
import { Gitignore, matchRules, parseGitignore } from "../src/tools/gitignore.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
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

/** Write files under the sandbox's working folder: path to content. */
function files(tree: Record<string, string>): void {
  for (const [path, content] of Object.entries(tree)) {
    const full = join(box.work, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

/**
 * The fixture project: a nested `.gitignore`, a `.git` folder, ignored files
 * at several depths and one re-included by `!`.
 */
function project(): void {
  files({
    ".gitignore": "node_modules/\n*.log\n/build\n",
    ".git/config": "needle in git\n",
    "README.md": "needle in the readme\n",
    "app.log": "needle in a log\n",
    "build/out.js": "needle in build\n",
    "node_modules/pkg/index.js": "needle in a package\n",
    "src/main.ts": "const a = 1;\n// needle one\nconst b = 2;\nconst c = 3;\nconst d = 4;\n// needle two\nconst e = 5;\n",
    "src/b.ts": "needle\n",
    "src/.gitignore": "generated/\nsecret.ts\n!keep.log\n",
    "src/secret.ts": "needle secret\n",
    "src/keep.log": "needle kept\n",
    "src/generated/gen.ts": "needle generated\n",
    "src/deep/build/x.ts": "needle deep build\n",
    "docs/guide.md": "no match here\n",
  });
}

/** The text of the tool result the model was sent back, from the second request. */
function resultOf(request: { json: any }): { text: string; isError: boolean } {
  for (const message of request.json.messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "tool_result") continue;
      const text = typeof block.content === "string" ? block.content : block.content.map((c: any) => c.text ?? "").join("");
      return { text, isError: block.is_error === true };
    }
  }
  throw new Error("no tool result in the request");
}

/** Have the model call one tool, then reply; returns what the tool gave back and the run's output. */
async function call(name: string, input: unknown, args: string[] = [], extraEnv: Record<string, string> = {}) {
  fake.script({ chunks: [], toolUse: { name, input } }, { chunks: ["Done."] });
  const run = await box.run([...RUN, ...args], "go\n", { ...env, ...extraEnv });
  expect(run.code).toBe(0);
  expect(fake.requests).toHaveLength(2);
  return { ...resultOf(fake.requests[1]!), run };
}

// -------------------------------------------------------------------- grep

test("grep returns path:line: text lines sorted by path, skipping .gitignore'd files (nested ones too) and .git", async () => {
  project();

  const { text, isError } = await call("grep", { pattern: "needle" });

  expect(isError).toBe(false);
  expect(text.split("\n")).toEqual([
    "README.md:1: needle in the readme",
    "src/b.ts:1: needle",
    "src/deep/build/x.ts:1: needle deep build",
    "src/keep.log:1: needle kept",
    "src/main.ts:2: // needle one",
    "src/main.ts:6: // needle two",
  ]);
});

test("grep takes a glob filter, a path, ignoreCase and context lines", async () => {
  project();

  const byGlob = await call("grep", { pattern: "NEEDLE", ignoreCase: true, glob: "*.ts", path: "src" });
  expect(byGlob.text.split("\n")).toEqual([
    "src/b.ts:1: needle",
    "src/deep/build/x.ts:1: needle deep build",
    "src/main.ts:2: // needle one",
    "src/main.ts:6: // needle two",
  ]);

  fake.requests.length = 0;
  const withContext = await call("grep", { pattern: "needle", path: "src/main.ts", context: 1 });
  expect(withContext.text.split("\n")).toEqual([
    "src/main.ts-1- const a = 1;",
    "src/main.ts:2: // needle one",
    "src/main.ts-3- const b = 2;",
    "--",
    "src/main.ts-5- const d = 4;",
    "src/main.ts:6: // needle two",
    "src/main.ts-7- const e = 5;",
  ]);
});

test("grep with no match says so, and a bad pattern is a tool error", async () => {
  project();
  expect((await call("grep", { pattern: "absent-word" })).text).toBe("No matches for absent-word in ..");

  fake.requests.length = 0;
  const bad = await call("grep", { pattern: "(" });
  expect(bad.isError).toBe(true);
  expect(bad.text).toContain("not a valid regular expression");
});

// -------------------------------------------------------------------- find

test("find returns the paths matching a glob, sorted, folders ending in /", async () => {
  project();

  const byName = await call("find", { pattern: "*.ts" });
  expect(byName.text.split("\n")).toEqual(["src/b.ts", "src/deep/build/x.ts", "src/main.ts"]);

  fake.requests.length = 0;
  const byPath = await call("find", { pattern: "src/*" });
  expect(byPath.text.split("\n")).toEqual(["src/.gitignore", "src/b.ts", "src/deep/", "src/keep.log", "src/main.ts"]);
});

// ---------------------------------------------------------------------- ls

test("ls lists one folder: folders with /, files with sizes, and how many entries .gitignore hid", async () => {
  project();

  const root = await call("ls", {});
  expect(root.text).toBe(
    [".gitignore  27 bytes", "README.md  21 bytes", "docs/", "src/", "", "(4 entries not shown: ignored by .gitignore, or .git)"].join("\n"),
  );

  fake.requests.length = 0;
  const src = await call("ls", { path: "src" });
  expect(src.text.split("\n").slice(0, 5)).toEqual([".gitignore  31 bytes", "b.ts  7 bytes", "deep/", "keep.log  12 bytes", "main.ts  93 bytes"]);
  expect(src.text).toContain("(2 entries not shown");
});

// ---------------------------------------------------------------- .gitignore

test("the search.gitignore setting turns .gitignore off; .git stays skipped", async () => {
  project();
  files({ ".quartermaster/config.json": JSON.stringify({ search: { gitignore: false } }) });

  const { text } = await call("grep", { pattern: "needle" });

  expect(text).toContain("app.log:1: needle in a log");
  expect(text).toContain("build/out.js:1:");
  expect(text).toContain("node_modules/pkg/index.js:1:");
  expect(text).toContain("src/generated/gen.ts:1:");
  expect(text).toContain("src/secret.ts:1:");
  expect(text).not.toContain("needle in git");
});

describe("the .gitignore matcher", () => {
  test("follows gitignore's rules for anchors, folders, ** and !", () => {
    const rules = parseGitignore(["# a comment", "", "*.log", "!keep.log", "/top", "docs/", "a/**/z", "**/cache", "sub/*.tmp", "\\#hash"].join("\n"));
    const ignored = (path: string, isDir = false) => matchRules(rules, path, isDir) === true;

    expect(ignored("x.log")).toBe(true);
    expect(ignored("deep/down/x.log")).toBe(true);
    expect(ignored("keep.log")).toBe(false);
    expect(ignored("top")).toBe(true);
    expect(ignored("nested/top")).toBe(false);
    expect(ignored("docs", true)).toBe(true);
    expect(ignored("docs")).toBe(false);
    expect(ignored("a/z")).toBe(true);
    expect(ignored("a/b/c/z")).toBe(true);
    expect(ignored("x/y/cache", true)).toBe(true);
    expect(ignored("sub/a.tmp")).toBe(true);
    expect(ignored("other/sub/a.tmp")).toBe(false);
    expect(ignored("#hash")).toBe(true);
    expect(ignored("readme.md")).toBe(false);
  });

  test("Gitignore.ignores reads nested files and sees ignored folders on the way", () => {
    project();
    const ignore = new Gitignore(box.work);

    expect(ignore.ignores("node_modules/pkg/index.js", false)).toBe(true);
    expect(ignore.ignores("src/generated/gen.ts", false)).toBe(true);
    expect(ignore.ignores("src/keep.log", false)).toBe(false);
    expect(ignore.ignores("src/main.ts", false)).toBe(false);
    expect(ignore.ignores(".git/config", false)).toBe(true);
    expect(ignore.ignores("build", true)).toBe(true);
    expect(ignore.ignores("src/deep/build", true)).toBe(false);
  });
});

// ------------------------------------------------------------- confinement

describe("a path outside the session's folder is refused", () => {
  for (const tool of ["grep", "find", "ls"] as const) {
    test(`${tool}: through .., and as an absolute path elsewhere`, async () => {
      writeFileSync(join(box.home, "outside.txt"), "needle outside");
      const input = (path: string) => (tool === "ls" ? { path } : { pattern: tool === "grep" ? "needle" : "*", path });

      const up = await call(tool, input("../home"));
      expect(up.isError).toBe(true);
      expect(up.text).toContain("outside the session's folder");
      expect(up.text).not.toContain("needle outside");

      fake.requests.length = 0;
      const absolute = await call(tool, input(box.home));
      expect(absolute.isError).toBe(true);
      expect(absolute.text).toContain("outside the session's folder");
    });
  }

  test("through a link that points out, given as the path or met in a walk", async () => {
    files({ "inside.txt": "needle inside" });
    writeFileSync(join(box.home, "outside.txt"), "needle outside");
    try {
      // A junction needs no special rights on Windows; elsewhere it is a plain symlink.
      symlinkSync(box.home, join(box.work, "escape"), "junction");
    } catch {
      console.warn("skipped: cannot make a link here");
      return;
    }

    const given = await call("ls", { path: "escape" });
    expect(given.isError).toBe(true);
    expect(given.text).toContain("leads out through a link");

    fake.requests.length = 0;
    const walked = await call("grep", { pattern: "needle" });
    expect(walked.isError).toBe(false);
    expect(walked.text).toBe("inside.txt:1: needle inside");

    fake.requests.length = 0;
    const read = await call("read", { path: "escape/outside.txt" });
    expect(read.isError).toBe(true);
    expect(read.text).not.toContain("needle outside");
  });
});

// --------------------------------------------------------------------- cap

test("each search tool says when the output cap cut it off", async () => {
  const many: Record<string, string> = {};
  for (let i = 0; i < 100; i++) many[`f${String(i).padStart(3, "0")}.txt`] = "needle\n";
  files(many);

  for (const [tool, input, what] of [
    ["grep", { pattern: "needle" }, "lines"],
    ["find", { pattern: "*.txt" }, "paths"],
    ["ls", {}, "entries"],
  ] as const) {
    fake.requests.length = 0;
    const { text, isError } = await call(tool, input, ["--tool-output-cap", "500"]);
    expect(isError).toBe(false);
    expect(text.length).toBeLessThanOrEqual(500);
    expect(text.startsWith("f000.txt")).toBe(true);
    expect(text).toMatch(new RegExp(`\\[Output cut at the tool output cap: these are the first \\d+ ${what}; there are more\\.`));
    expect(text).not.toContain("f099.txt");
  }
});

// -------------------------------------------------------------- permission

test("the search tools never ask permission, even at the ask level", async () => {
  project();
  fake.script(
    { chunks: [], toolUse: { name: "grep", input: { pattern: "needle" } } },
    { chunks: [], toolUse: { name: "find", input: { pattern: "*.md" } } },
    { chunks: [], toolUse: { name: "ls", input: {} } },
    { chunks: ["Looked around."] },
  );

  // No answer is given: a prompt would deny the call for want of input.
  const result = await box.run([...RUN, "--permissions", "ask"], "look around\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain("Allow?");
  expect(result.stdout).toContain("Looked around.");
  const events = box.records()[0]!;
  // Each call is recorded as allowed because it only reads (ticket 04), and none was asked about.
  const decisions = events.filter((e) => e.type === "permission") as any[];
  expect(decisions.map((e) => [e.name, e.decision, e.how])).toEqual([
    ["grep", "allowed", "read_only"],
    ["find", "allowed", "read_only"],
    ["ls", "allowed", "read_only"],
  ]);
  const results = events.filter((e) => e.type === "tool_result") as any[];
  expect(results.map((e) => e.message.toolName)).toEqual(["grep", "find", "ls"]);
  expect(results.every((e) => e.message.isError === false)).toBe(true);
});

// ------------------------------------------------------------ tools on/off

test("a tool turned off is missing from the first request and the record, and the set stays fixed", async () => {
  files({ ".quartermaster/config.json": JSON.stringify({ tools: { shell: false, find: false } }) });
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] });

  const result = await box.run(RUN, "one\ntwo\n", env);

  expect(result.code).toBe(0);
  const names = (request: { json: any }) => request.json.tools.map((t: any) => t.name);
  expect(names(fake.requests[0]!)).toEqual(["read", "write", "edit", "grep", "ls", "memory_search", "memory_get", "tasks"]);
  expect(JSON.stringify(fake.requests[1]!.json.tools)).toBe(JSON.stringify(fake.requests[0]!.json.tools));
  const start = box.records()[0]![0] as any;
  expect(start.tools.map((t: any) => t.name)).toEqual(["read", "write", "edit", "grep", "ls", "memory_search", "memory_get", "tasks"]);
});

test("every built-in tool is on by default, the search tools after the others", async () => {
  fake.script({ chunks: ["Hi."] });

  await box.run(RUN, "hi\n", env);

  // Then the task list's tool (ticket 07), a built-in extension's.
  expect(fake.requests[0]!.json.tools.map((t: any) => t.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "memory_search", "memory_get", "tasks"]);
});

// ------------------------------------------------------------------- shell

const gitBash = findGitBash();

test.skipIf(!gitBash)("shell: \"bash\" runs commands through Git Bash, and the tool says so", async () => {
  files({ ".quartermaster/config.json": JSON.stringify({ shell: "bash" }), "hello.txt": "from a file\n" });

  fake.script({ chunks: [], toolUse: { name: "shell", input: { command: "echo \"$BASH_VERSION\" && cat hello.txt | tr a-z A-Z" } } }, { chunks: ["Ran."] });
  // "y" answers the permission prompt for the command.
  const run = await box.run(RUN, "go\ny\n", env);
  expect(run.code).toBe(0);
  const { text, isError } = resultOf(fake.requests[1]!);
  expect(isError).toBe(false);
  expect(text).toContain("Exit code: 0");
  expect(text).toMatch(/\d+\.\d+\.\d+/);
  // `tr` is Git Bash's own; PowerShell has none.
  expect(text).toContain("FROM A FILE");

  const start = box.records()[0]![0] as any;
  expect(start.shell).toBe("bash");
  const shellTool = fake.requests[0]!.json.tools.find((t: any) => t.name === "shell");
  expect(shellTool.description).toContain("Git Bash");
  expect(shellTool.input_schema.properties.command.description).toContain("bash");
});

test("shell defaults to PowerShell, and the tool says so", async () => {
  fake.script({ chunks: ["Hi."] });

  await box.run(RUN, "hi\n", env);

  const shellTool = fake.requests[0]!.json.tools.find((t: any) => t.name === "shell");
  expect(shellTool.description).toContain("PowerShell");
  expect(["pwsh", "powershell"]).toContain((box.records()[0]![0] as any).shell);
});

test("shell: \"bash\" without Git Bash stops the session at start, saying what to install or set", async () => {
  files({ ".quartermaster/config.json": JSON.stringify({ shell: "bash" }) });

  const result = await box.run(RUN, "hi\n", { ...env, QM_GIT_BASH: join(box.home, "no-such-bash.exe") });

  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(join(box.work, ".quartermaster", "config.json"));
  expect(result.stderr).toContain("Git Bash was not found");
  expect(result.stderr).toContain("Install Git for Windows");
  expect(result.stderr).toContain('set "shell" to "powershell"');
  expect(fake.requests).toHaveLength(0);
  expect(box.recordFiles()).toEqual([]);
});
