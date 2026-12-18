import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { noExtensions } from "../src/extensions.ts";
import { connect } from "../src/gateway.ts";
import { decideWithoutAsking } from "../src/permissions.ts";
import { newSessionId } from "../src/record.ts";
import { Session } from "../src/runner.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { browserTool } from "../src/browser/tool.ts";
import { CodeTools } from "../src/code/tools.ts";
import { readOnlyCall } from "../src/tools/context.ts";
import { fileTool } from "../src/tools/file.ts";

test("both names of a linked write are checked, even for new files and planned renames", () => {
  const link = (target: string, path: string) => symlinkSync(join(folder, target), join(folder, path), process.platform === "win32" ? "junction" : "dir");
  mkdirSync(join(folder, "ordinary"));
  link("ordinary", ".quartermaster/extensions/linked");
  link(".git/hooks", "linked-hooks");
  link("ordinary", "src");
  for (const path of [".quartermaster/extensions/linked/new.ts", "linked-hooks/new.ts", ".quartermaster/memory/.quartermaster/config.json"]) {
    expect(decideWithoutAsking(allowEdits(), "write", { path })).toBeUndefined();
    expect(decideWithoutAsking({ ...allowEdits(), writes: [join(folder, path)] }, "rename", { path: "a.ts" })).toBeUndefined();
  }
  expect(decideWithoutAsking(allowEdits(), "write", { path: "src/new.ts" })).toMatchObject({ how: "level" });
});

test("a rename from ordinary source asks before editing an extension and honors refusal", async () => {
  const fake = startFakeProvider();
  const home = process.env.QM_HOME, url = process.env.QM_ANTHROPIC_BASE_URL;
  let session: Session | undefined;
  try {
    process.env.QM_HOME = join(folder, "home");
    process.env.QM_ANTHROPIC_BASE_URL = fake.url;
    setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
    const source = join(folder, "a.ts"), extension = join(folder, ".quartermaster/extensions/b.ts");
    writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ files: ["a.ts", ".quartermaster/extensions/b.ts"] }));
    writeFileSync(source, "export const item = 1;");
    writeFileSync(extension, 'import { item } from "../../a"; export const b = item;');
    fake.script({ chunks: [], toolUse: { id: "r1", name: "rename", input: { path: "a.ts", symbol: "item", newName: "renamed" } } }, { chunks: ["Done."] });
    const prompts: string[] = [];
    session = new Session({
      connection: await connect("anthropic", "claude-sonnet-4-5"), cwd: folder, permissionLevel: "allow-edits",
      extensions: noExtensions(newSessionId()), readAnswer: async () => "n",
      onEvent: event => { if (event.type === "permission_asked") prompts.push(event.description); },
    });
    await session.turn("rename item");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(".quartermaster/extensions/b.ts");
    for (const file of [source, extension]) expect(readFileSync(file, "utf8")).not.toContain("renamed");
  } finally {
    if (session && !session.ended) session.end("user_exit");
    if (home === undefined) delete process.env.QM_HOME;
    else process.env.QM_HOME = home;
    if (url === undefined) delete process.env.QM_ANTHROPIC_BASE_URL;
    else process.env.QM_ANTHROPIC_BASE_URL = url;
    await fake.stop();
  }
}, 30000);

// Under allow-edits a write is let through without asking. A write to the files that decide permissions, load
// code or run hooks would turn that into unasked commands: one write of `{"rules":[{"tool":"shell"}]}` to
// .quartermaster/permissions.json, and every later shell call ran unasked. Those writes are always asked about.

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "qm-protected-"));
  mkdirSync(join(folder, ".quartermaster", "extensions"), { recursive: true });
  mkdirSync(join(folder, ".git", "hooks"), { recursive: true });
});
afterEach(async () => {
  // Session.end starts LSP shutdown; Windows holds its cwd until the child exits.
  for (let attempt = 0; ; attempt++) {
    try {
      return rmSync(folder, { recursive: true, force: true });
    } catch (error) {
      if (attempt >= 40 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await Bun.sleep(100);
    }
  }
});

const allowEdits = () => ({ level: "allow-edits" as const, cwd: folder });

test.each([
  ".quartermaster/permissions.json",
  ".quartermaster/config.json",
  ".quartermaster/mcp.json",
  ".quartermaster/extensions/new.ts",
  ".git/hooks/pre-commit",
  ".git/config",
  "src/../.quartermaster/permissions.json",
  ".QuarterMaster/Permissions.json",
])("allow-edits asks before a write to %s", (path) => {
  expect(decideWithoutAsking(allowEdits(), "write", { path, content: "{}" })).toBeUndefined();
  expect(decideWithoutAsking(allowEdits(), "edit", { path, oldText: "a", newText: "b" })).toBeUndefined();
});

test("allow-edits asks before a write given as an absolute path, or through the file tool", () => {
  expect(decideWithoutAsking(allowEdits(), "write", { path: join(folder, ".quartermaster", "permissions.json"), content: "{}" })).toBeUndefined();
  expect(decideWithoutAsking(allowEdits(), "file", { op: "write", path: ".quartermaster/permissions.json", content: "{}" })).toBeUndefined();
});

test("allow-edits asks before a rename that would edit a protected file, whichever file it starts from", () => {
  const rename = { path: "src/a.ts", line: 1, column: 1, newName: "b" };
  const writes = [join(folder, "src", "a.ts"), join(folder, ".quartermaster", "extensions", "x.ts")];
  expect(decideWithoutAsking({ ...allowEdits(), writes }, "rename", rename)).toBeUndefined();
  expect(decideWithoutAsking({ ...allowEdits(), writes: writes.slice(0, 1) }, "rename", rename)).toMatchObject({ how: "level" });
});

test("an always-allow write rule does not reach the protected files either", () => {
  const rules = { match: () => [{ rule: { tool: "write" }, source: "user" as const, file: "permissions.json" }], save: () => { throw new Error(); }, propose: () => "", prefixProblem: () => undefined };
  expect(decideWithoutAsking({ level: "ask", cwd: folder, rules }, "write", { path: ".quartermaster/permissions.json", content: "{}" })).toBeUndefined();
  expect(decideWithoutAsking({ level: "ask", cwd: folder, rules }, "write", { path: "src/a.ts", content: "" })).toMatchObject({ how: "rule" });
});

test("allow-edits still lets ordinary writes through, the project's memory and workflows included", () => {
  for (const path of ["src/a.ts", "README.md", ".quartermaster/memory/note.md", ".quartermaster/workflows/ship.md", "docs/.gitkeep", ".gitignore"]) {
    expect(decideWithoutAsking(allowEdits(), "write", { path, content: "" })).toMatchObject({ decision: "allowed", how: "level" });
  }
});

test("yolo lets a protected write through: it already runs any command", () => {
  expect(decideWithoutAsking({ level: "yolo", cwd: folder }, "write", { path: ".quartermaster/permissions.json", content: "{}" })).toMatchObject({ how: "yolo" });
});

test("each tool declares which of its calls are read-only: the code lookups, a file read and the browser's looking actions", () => {
  const browser = browserTool(() => { throw new Error("not run"); });
  const code = new CodeTools({ cwd: folder, adapter: null }).tools();
  const file = fileTool({});
  const tools = new Map<string, { readOnly?: unknown }>([...code, browser, file].map((tool) => [tool.name, tool]));
  const check = { level: "ask" as const, readOnly: (name: string, args: unknown) => readOnlyCall(tools.get(name) as never, args) };
  for (const name of ["definition", "references", "diagnostics"]) expect(decideWithoutAsking(check, name, { path: "a.ts" })).toMatchObject({ how: "read_only" });
  expect(decideWithoutAsking(check, "rename", { path: "a.ts", newName: "b" })).toBeUndefined();
  for (const action of ["snapshot", "console", "screenshot"]) expect(decideWithoutAsking(check, "browser", { action })).toMatchObject({ how: "read_only" });
  for (const action of ["open", "click", "type"]) expect(decideWithoutAsking(check, "browser", { action })).toBeUndefined();
  expect(decideWithoutAsking(check, "file", { op: "read", path: "a.ts" })).toMatchObject({ how: "read_only" });
  expect(decideWithoutAsking(check, "file", { op: "write", path: "a.ts", content: "" })).toBeUndefined();
  // A tool that declares nothing is asked about.
  expect(decideWithoutAsking(check, "read", { path: "a.ts" })).toBeUndefined();
});
