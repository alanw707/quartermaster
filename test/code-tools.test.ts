import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { continueSession } from "../src/continue.ts";
import { sha256 } from "../src/checkpoints/store.ts";
import type { PermissionLevel } from "../src/permissions.ts";
import { LspAdapter } from "../src/code/adapter.ts";
import { CodeTools, diagnosticsText, FALLBACK, NO_LANGUAGE } from "../src/code/tools.ts";
import { findTypeScriptServer, typescriptAdapter } from "../src/code/typescript.ts";
import { previewPrompts } from "../src/prompt-preview.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// Milestone eleven, tickets 02–04: the code tools through the runner in-process, over the fake
// provider, on a copy of the TypeScript fixture answered by TypeScript 7's real language server.
// Every record passes the rebuild check (ADR-0013) in `afterEach`.

const FIXTURE = join(import.meta.dir, "fixtures", "code", "typescript");
const CODE = ["definition", "references", "diagnostics", "rename"];

let fake: FakeProvider;
let root: string;
let work: string;
const sessions: Session[] = [];
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-code-tools-"));
  work = join(root, "work");
  mkdirSync(work);
  process.env.QM_HOME = join(root, "home");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(async () => {
  for (const s of sessions.splice(0)) if (!s.ended) s.end("user_exit");
  await fake.stop();
  process.env.QM_HOME = saved.home;
  process.env.QM_ANTHROPIC_BASE_URL = saved.base;
  if (saved.home === undefined) delete process.env.QM_HOME;
  if (saved.base === undefined) delete process.env.QM_ANTHROPIC_BASE_URL;
  try {
    checkRecords(recordFiles());
  } finally {
    // Session.end initiates LSP shutdown. Yield between attempts so the
    // child can answer shutdown and release its working directory on Windows.
    for (let attempt = 0; ; attempt++) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (attempt >= 40 || (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY")) throw error;
        await Bun.sleep(100);
      }
    }
  }
});

function recordFiles(): string[] {
  const dir = join(root, "home", "sessions");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)) : [];
}

/** The fixture copied into the session's folder. */
function typescriptFolder(): void {
  cpSync(FIXTURE, work, { recursive: true });
}

async function session(level: PermissionLevel = "yolo", answers: string[] = []) {
  const events: RunnerEvent[] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    permissionLevel: level,
    onEvent: (event) => events.push(event),
    readAnswer: async () => answers.shift(),
    extensions: noExtensions(newSessionId()),
  });
  sessions.push(s);
  return { s, events, record: () => readEvents(s.record.path) };
}

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const resultText = (events: SessionEvent[], id: string) => {
  const result = events.find((e) => e.type === "tool_result" && (e.message as any).toolCallId === id)!;
  return { text: (result.message as any).content.map((c: any) => c.text).join(""), isError: (result.message as any).isError as boolean };
};
const toolNames = (events: SessionEvent[]) => (events.find((e) => e.type === "session_start")!.tools as { name: string }[]).map((t) => t.name);

test("in a TypeScript folder the four code tools are sent right before delegate; definition and references are answered, a new caller included", async () => {
  typescriptFolder();
  fake.script(
    call("d1", "definition", { path: "src/main.ts", symbol: "areaOf", line: 4 }),
    call("w1", "write", { path: "src/extra.ts", content: 'import { areaOf } from "./shapes";\nexport const extra = areaOf({ side: 5 });\n' }),
    call("r1", "references", { path: "src/shapes.ts", line: 5, column: 17 }),
    { chunks: ["Done."] },
  );
  const { s, record } = await session();
  expect(await s.turn("where is areaOf, and who calls it?")).toBe(true);
  s.end("user_exit");
  const events = record();
  expect(toolNames(events).slice(-6)).toEqual([...CODE, "web_search", "delegate"]);
  // The prompt preview shows them as the session sent them, byte for byte (this session has no extensions, so no `tasks`).
  const codeOf = (tools: { name: string }[]) => JSON.stringify(tools.filter((tool) => CODE.includes(tool.name)));
  expect(codeOf((await previewPrompts(work)).tools)).toBe(codeOf(events.find((e) => e.type === "session_start")!.tools as { name: string }[]));

  const definition = resultText(events, "d1");
  expect(definition.isError).toBe(false);
  expect(definition.text).toBe("Defined at:\nsrc/shapes.ts:5:17: export function areaOf(square: Square): number {");

  // The `write` told the server of the new file, so references finds its caller at once.
  const references = resultText(events, "r1");
  expect(references.isError).toBe(false);
  for (const file of ["src/shapes.ts:5:17", "src/main.ts:4:13", "src/totals.ts:4:48", "src/broken.ts:4:23", "src/emoji.ts:4:28", "src/extra.ts:2:22"]) {
    expect(references.text).toContain(file);
  }
  expect(references.text.split("\n")[0]).toMatch(/^11 references in 6 files, the declaration included:$/);
}, 60_000);

test("diagnostics list errors with their positions and count the hints", async () => {
  typescriptFolder();
  // An unused name: a hint, not an error, under the fixture's settings.
  writeFileSync(join(work, "src", "unused.ts"), "export function f(): number {\n  const unused = 1;\n  return 2;\n}\n");
  fake.script(call("g1", "diagnostics", {}), call("g2", "diagnostics", { path: "src/unused.ts" }), call("g3", "diagnostics", { path: "src/main.ts" }), { chunks: ["Done."] });
  const { s, record } = await session();
  expect(await s.turn("any type errors?")).toBe(true);
  s.end("user_exit");
  const events = record();

  const project = resultText(events, "g1");
  expect(project.isError).toBe(false);
  const lines = project.text.split("\n");
  expect(lines[0]).toMatch(/^1 error and 0 warnings in 1 file\. \d+ hints? \(unused names and suggestions\) not shown\.$/);
  expect(lines[1]).toBe("src/broken.ts:4:7: error TS2322: Type 'number' is not assignable to type 'string'.");
  expect(lines).toHaveLength(2);

  expect(resultText(events, "g2").text).toBe("No errors or warnings in src/unused.ts. 1 hint (unused names and suggestions) not shown.");
  expect(resultText(events, "g3").text).toBe("No errors or warnings in src/main.ts.");
}, 60_000);

test("diagnostics stay under the output cap, errors first", () => {
  const many = Array.from({ length: 2000 }, (_, i) => ({
    file: `C:/p/src/f${i % 7}.ts`,
    start: { line: i + 1, column: 1 },
    end: { line: i + 1, column: 2 },
    severity: (i % 3 === 0 ? "warning" : "error") as "warning" | "error",
    message: "Something is wrong here.",
    code: 2322,
    source: "ts",
  }));
  const out = diagnosticsText([...many, { ...many[0]!, severity: "hint" }], "the project", (file) => file.slice(3), 5_000);
  expect(out.length).toBeLessThanOrEqual(5_000);
  expect(out.split("\n")[0]).toBe("1333 errors and 667 warnings in 7 files. 1 hint (unused names and suggestions) not shown.");
  expect(out.split("\n")[1]).toContain(": error TS2322:");
  expect(out.split("\n").at(-1)).toMatch(/^… \d+ more not shown\.$/);
});

test("a rename asks once with a diff per file, is applied through checkpoints, and the fixture then passes tsc", async () => {
  typescriptFolder();
  rmSync(join(work, "src", "broken.ts"));
  fake.script(call("n1", "rename", { path: "src/shapes.ts", symbol: "areaOf", newName: "squareArea" }), { chunks: ["Renamed."] });
  const { s, events, record } = await session("ask", ["y"]);
  expect(await s.turn("rename areaOf to squareArea")).toBe(true);
  s.end("user_exit");

  const asked = events.filter((e) => e.type === "permission_asked") as Extract<RunnerEvent, { type: "permission_asked" }>[];
  expect(asked).toHaveLength(1);
  const description = asked[0]!.description;
  expect(description.split("\n")[0]).toBe("Permission needed to rename areaOf to squareArea: 7 changes in 4 files:");
  for (const file of ["src/emoji.ts", "src/main.ts", "src/shapes.ts", "src/totals.ts"]) expect(description).toContain(`  | --- ${file}\n  | +++ ${file}`);
  expect(description).toContain("  | -export function areaOf(square: Square): number {\n  | +export function squareArea(square: Square): number {");

  const recorded = record();
  const result = resultText(recorded, "n1");
  expect(result.isError).toBe(false);
  expect(result.text).toBe("Renamed areaOf to squareArea: 7 changes in 4 files: src/emoji.ts (2), src/main.ts (2), src/shapes.ts (1), src/totals.ts (2).");
  const before = readFileSync(join(FIXTURE, "src", "shapes.ts"), "utf8");
  const after = readFileSync(join(work, "src", "shapes.ts"), "utf8");
  expect(after).toBe(before.replace("areaOf", "squareArea"));
  for (const file of ["main.ts", "totals.ts", "emoji.ts"]) expect(readFileSync(join(work, "src", file), "utf8")).not.toContain("areaOf");

  // One `file_changed` a file, `by: "rename"`, right before the result, both contents stored.
  const changes = recorded.filter((e) => e.type === "file_changed");
  expect(changes.map((e) => e.path).sort()).toEqual(["src/emoji.ts", "src/main.ts", "src/shapes.ts", "src/totals.ts"]);
  expect(changes.every((e) => e.by === "rename" && e.stored === true && e.toolCallId === "n1")).toBe(true);
  expect(changes.find((e) => e.path === "src/shapes.ts")).toMatchObject({ before: sha256(before), after: sha256(after) });
  const permission = recorded.find((e) => e.type === "permission")!;
  expect(permission).toMatchObject({ name: "rename", decision: "allowed", by: "user", how: "asked" });

  const tsc = (await findTypeScriptServer(work))!.exe;
  const check = Bun.spawnSync([tsc, "--noEmit", "-p", join(work, "tsconfig.json")], { cwd: work, stdout: "pipe", stderr: "pipe" });
  expect(check.stdout.toString() + check.stderr.toString()).toBe("");
  expect(check.exitCode).toBe(0);
}, 60_000);

test("a refused rename writes nothing", async () => {
  typescriptFolder();
  fake.script(call("n1", "rename", { path: "src/shapes.ts", line: 5, column: 17, newName: "squareArea" }), { chunks: ["OK."] });
  const { s, record } = await session("ask", ["n"]);
  expect(await s.turn("rename it")).toBe(true);
  s.end("user_exit");
  const recorded = record();
  expect(recorded.filter((e) => e.type === "file_changed")).toEqual([]);
  expect(resultText(recorded, "n1")).toMatchObject({ isError: true });
  for (const file of ["shapes.ts", "main.ts", "totals.ts", "emoji.ts", "broken.ts"]) {
    expect(readFileSync(join(work, "src", file), "utf8")).toBe(readFileSync(join(FIXTURE, "src", file), "utf8"));
  }
}, 60_000);

test("the allow-edits level lets a rename through; one with nothing to rename is decided as read-only and changes nothing", async () => {
  typescriptFolder();
  fake.script(
    call("n1", "rename", { path: "src/main.ts", symbol: "one", newName: "single" }),
    call("n2", "rename", { path: "src/main.ts", line: 3, column: 1, newName: "nothing" }),
    { chunks: ["OK."] },
  );
  const { s, events, record } = await session("allow-edits");
  expect(await s.turn("rename")).toBe(true);
  s.end("user_exit");
  expect(events.filter((e) => e.type === "permission_asked")).toEqual([]);
  const recorded = record();
  expect(recorded.filter((e) => e.type === "permission").map((e) => [e.toolCallId, e.how])).toEqual([["n1", "level"], ["n2", "read_only"]]);
  expect(resultText(recorded, "n1").text).toBe("Renamed one to single: 2 changes in 1 file: src/main.ts (2).");
  expect(resultText(recorded, "n2").isError).toBe(true);
  expect(recorded.filter((e) => e.type === "file_changed").map((e) => e.toolCallId)).toEqual(["n1"]);
}, 60_000);

test("under ask, definition, references and diagnostics are decided as read-only and never prompt", async () => {
  typescriptFolder();
  fake.script(
    call("d1", "definition", { path: "src/main.ts", symbol: "areaOf", line: 4 }),
    call("r1", "references", { path: "src/shapes.ts", line: 5, column: 17 }),
    call("g1", "diagnostics", { path: "src/broken.ts" }),
    { chunks: ["OK."] },
  );
  const { s, events, record } = await session("ask");
  expect(await s.turn("look around")).toBe(true);
  s.end("user_exit");
  expect(events.filter((e) => e.type === "permission_asked")).toEqual([]);
  const recorded = record();
  expect(recorded.filter((e) => e.type === "permission").map((e) => [e.toolCallId, e.decision, e.how])).toEqual([
    ["d1", "allowed", "read_only"],
    ["r1", "allowed", "read_only"],
    ["g1", "allowed", "read_only"],
  ]);
  for (const id of ["d1", "r1", "g1"]) expect(resultText(recorded, id).isError).toBe(false);
}, 60_000);

test("a folder without TypeScript gets no code tools", async () => {
  writeFileSync(join(work, "notes.txt"), "plain\n");
  fake.script({ chunks: ["Hi."] });
  const { s, record } = await session();
  await s.turn("hi");
  s.end("user_exit");
  const names = toolNames(record());
  for (const name of CODE) expect(names).not.toContain(name);
  expect(names.at(-1)).toBe("delegate");
});

test("a continued session keeps its recorded tool set: the code tools with its tsconfig gone, none when it recorded none", async () => {
  typescriptFolder();
  fake.script({ chunks: ["One."] }, call("d1", "definition", { path: "src/main.ts", line: 4, column: 13 }), { chunks: ["Two."] });
  const { s, record } = await session();
  await s.turn("one");
  s.end("user_exit");
  rmSync(join(work, "tsconfig.json"));
  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  sessions.push(continued);
  await continued.turn("two");
  continued.end("user_exit");
  const events = record();
  expect(toolNames(events).slice(-6)).toEqual([...CODE, "web_search", "delegate"]);
  expect(resultText(events, "d1")).toEqual({ text: `${NO_LANGUAGE} ${FALLBACK}`, isError: true });

  // A session that recorded none gets none, though its folder now holds TypeScript.
  const other = join(root, "other");
  mkdirSync(other);
  work = other;
  fake.script({ chunks: ["Three."] }, { chunks: ["Four."] });
  const plain = await session();
  await plain.s.turn("three");
  plain.s.end("user_exit");
  writeFileSync(join(other, "tsconfig.json"), "{}\n");
  const again = await continueSession(plain.s.record.sessionId, { onEvent: () => {} });
  sessions.push(again);
  await again.turn("four");
  again.end("user_exit");
  for (const name of CODE) expect(toolNames(plain.record())).not.toContain(name);
  const sent = (fake.requests.at(-1)!.json as { tools: { name: string }[] }).tools.map((t) => t.name);
  expect(sent.length).toBeGreaterThan(0);
  for (const name of CODE) expect(sent).not.toContain(name);
}, 60_000);

test("a language server that cannot start gives an error naming grep and read", async () => {
  typescriptFolder();
  const adapter = new LspAdapter({
    language: "TypeScript",
    root: work,
    server: async () => ({ unavailable: "No TypeScript 7 language server." }),
    projectFiles: async () => [],
  });
  const tools = new CodeTools({ cwd: work, adapter }).tools();
  for (const tool of tools) {
    const args = tool.name === "diagnostics" ? {} : { path: "src/main.ts", line: 4, column: 13, ...(tool.name === "rename" ? { newName: "x" } : {}) };
    await expect(tool.execute(`c-${tool.name}`, args as any)).rejects.toThrow(`No TypeScript 7 language server. ${FALLBACK}`);
  }
  await adapter.stop();
});

test("a file changed while the rename was asked about stops it whole; a file read before a rename may be edited after it", async () => {
  typescriptFolder();
  fake.script(
    call("n1", "rename", { path: "src/shapes.ts", symbol: "areaOf", newName: "squareArea" }),
    call("r1", "read", { path: "src/main.ts" }),
    call("n2", "rename", { path: "src/main.ts", symbol: "one", newName: "single" }),
    call("e1", "edit", { path: "src/main.ts", oldText: "single}", newText: "single}!" }),
    call("e2", "edit", { path: "src/totals.ts", oldText: "sum +", newText: "sum  +" }),
    { chunks: ["OK."] },
  );
  const events: RunnerEvent[] = [];
  let asked = 0;
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    permissionLevel: "ask",
    onEvent: (event) => events.push(event),
    readAnswer: async () => {
      asked += 1;
      // While the first rename is asked about, the developer changes one of its files.
      if (asked === 1) writeFileSync(join(work, "src", "totals.ts"), readFileSync(join(work, "src", "totals.ts"), "utf8") + "// touched\n");
      return "y";
    },
    extensions: noExtensions(newSessionId()),
  });
  sessions.push(s);
  expect(await s.turn("go")).toBe(true);
  s.end("user_exit");
  const recorded = readEvents(s.record.path);
  expect(resultText(recorded, "n1")).toEqual({ text: "src/totals.ts changed since the rename was worked out. Nothing was changed; call rename again.", isError: true });
  expect(readFileSync(join(work, "src", "shapes.ts"), "utf8")).toContain("areaOf");
  expect(resultText(recorded, "n2").isError).toBe(false);
  // main.ts was read, so it is seen as renamed; totals.ts never was, so the guard still refuses an edit of it.
  expect(resultText(recorded, "e1").isError).toBe(false);
  expect(resultText(recorded, "e2")).toMatchObject({ isError: true, text: expect.stringContaining("src/totals.ts changed since you last read it") });
  expect(recorded.filter((e) => e.type === "file_changed").map((e) => [e.toolCallId, e.by])).toEqual([["n2", "rename"], ["e1", "edit"]]);
}, 60_000);

test("references and rename follow immediate external moves, additions and removals without a tool notification", async () => {
  typescriptFolder();
  const ts = typescriptAdapter(work)!;
  const file = (name: string) => join(work, "src", name);
  const caller = file("totals.ts");
  const late = file("late.ts");
  const comment = "// Keep this developer comment.\n";
  const previous = readFileSync(caller, "utf8");
  const references = async () => (await ts.references(file("shapes.ts"), 5, 17))
    .filter(r => r.file === caller || r.file === late).map(r => basename(r.file) + ":" + r.start.line).sort();
  try {
    expect(await references()).toEqual(["totals.ts:1", "totals.ts:4"]);
    writeFileSync(caller, comment + previous);
    writeFileSync(late, previous);
    expect(await references()).toEqual(["late.ts:1", "late.ts:4", "totals.ts:2", "totals.ts:5"]);
    rmSync(late);
    expect(await references()).toEqual(["totals.ts:2", "totals.ts:5"]);
    writeFileSync(caller, comment + comment + previous);
    const tools = new CodeTools({ cwd: work, adapter: ts });
    const rename = tools.tools().find(tool => tool.name === "rename")!;
    await rename.execute("rename1", { path: "src/shapes.ts", symbol: "areaOf", newName: "squareArea" });
    expect(readFileSync(caller, "utf8")).toBe(comment + comment + previous.replaceAll("areaOf", "squareArea"));
  } finally {
    await ts.stop();
  }
}, 30_000);

test("a new caller during permission invalidates the entire rename preview", async () => {
  typescriptFolder();
  const ts = typescriptAdapter(work)!;
  const tools = new CodeTools({ cwd: work, adapter: ts });
  const args = { path: "src/shapes.ts", symbol: "areaOf", newName: "squareArea" };
  const before = readFileSync(join(work, args.path), "utf8");
  try {
    expect(await tools.planRename("preview", args)).toHaveProperty("files");
    writeFileSync(join(work, "src", "another.ts"), 'import { areaOf } from "./shapes";\nexport const x = areaOf({ side: 1 });\n');
    const rename = tools.tools().find(tool => tool.name === "rename")!;
    await expect(rename.execute("preview", args)).rejects.toThrow("call rename again");
    expect(readFileSync(join(work, args.path), "utf8")).toBe(before);
  } finally {
    await ts.stop();
  }
}, 30_000);

test("an external write while the server answers a rename invalidates the result before the prompt", async () => {
  typescriptFolder();
  const ts = typescriptAdapter(work)!;
  try {
    const client = await ts.client();
    const request = client.request.bind(client);
    const caller = join(work, "src", "totals.ts");
    const source = readFileSync(caller, "utf8");
    client.request = async <T>(method: string, params: unknown, timeout?: number) => {
      const result = await request<T>(method, params, timeout);
      if (method === "textDocument/rename") writeFileSync(caller, "// Saved while waiting.\n" + source);
      return result;
    };
    const tools = new CodeTools({ cwd: work, adapter: ts });
    const plan = await tools.planRename("stale", { path: "src/shapes.ts", symbol: "areaOf", newName: "squareArea" });
    expect(plan).toHaveProperty("error");
    expect("error" in plan && plan.error.message).toContain("changed during the rename");
    expect(readFileSync(caller, "utf8")).toBe("// Saved while waiting.\n" + source);
  } finally {
    await ts.stop();
  }
}, 30_000);

test("a nested checkout and tagged cache changing do not cancel the outer project's rename", async () => {
  typescriptFolder();
  const dirs = ["second", "cache"].map(name => join(work, name));
  for (const dir of dirs) mkdirSync(dir);
  writeFileSync(join(work, "second", ".git"), "gitdir: elsewhere\n");
  writeFileSync(join(work, "cache", "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
  const ts = typescriptAdapter(work)!;
  const tools = new CodeTools({ cwd: work, adapter: ts });
  const args = { path: "src/shapes.ts", symbol: "areaOf", newName: "squareArea" };
  try {
    expect(await tools.planRename("outer", args)).toHaveProperty("files");
    for (const dir of dirs) writeFileSync(join(dir, "other.ts"), "export const other = 3;\n");
    const rename = tools.tools().find(tool => tool.name === "rename")!;
    await rename.execute("outer", args);
    expect(readFileSync(join(work, args.path), "utf8")).toContain("function squareArea");
    for (const dir of dirs) expect(readFileSync(join(dir, "other.ts"), "utf8")).toBe("export const other = 3;\n");
  } finally {
    await ts.stop();
  }
}, 30_000);

test("a lookup takes the project's source inventory once, skipping what .gitignore ignores, and still sees an answer's file change", async () => {
  typescriptFolder();
  mkdirSync(join(work, "generated"));
  writeFileSync(join(work, ".gitignore"), "generated/\n");
  writeFileSync(join(work, "generated", "big.ts"), "export const big = 1;\n");
  const ts = typescriptAdapter(work)!;
  const lang = (ts as unknown as { lang: { sourceVersions: () => Promise<Map<string, string>> } }).lang;
  const inventory = lang.sourceVersions;
  let taken = 0;
  let last = new Map<string, string>();
  lang.sourceVersions = async () => {
    taken++;
    return (last = await inventory());
  };
  try {
    await ts.references(join(work, "src", "shapes.ts"), 5, 17);
    await ts.definition(join(work, "src", "main.ts"), 4, 13);
    expect(taken).toBe(2);
    expect([...last.keys()].some((file) => file.includes("generated"))).toBe(false);
    expect([...last.keys()].some((file) => file.endsWith("shapes.ts"))).toBe(true);
    // A file of the answer written while the server answers: the answer is refused, as before.
    const client = await ts.client();
    const request = client.request.bind(client);
    const caller = join(work, "src", "totals.ts");
    client.request = async <T>(method: string, params: unknown, timeout?: number) => {
      const result = await request<T>(method, params, timeout);
      if (method === "textDocument/references") writeFileSync(caller, "// Saved while waiting.\n" + readFileSync(caller, "utf8"));
      return result;
    };
    await expect(ts.references(join(work, "src", "shapes.ts"), 5, 17)).rejects.toThrow("Source files changed during lookup");
    expect(taken).toBe(3);
  } finally {
    await ts.stop();
  }
}, 30_000);
