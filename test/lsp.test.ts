import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyEdits, CodeIntelligenceError, fromLspPosition, LspAdapter, toLspPosition, type CodeLocation } from "../src/code/adapter.ts";
import { FrameReader, frame, LspClient, LspError, pathToUri, uriToPath } from "../src/code/lsp.ts";
import { findTypeScriptServer, hasTypeScript, typescriptAdapter } from "../src/code/typescript.ts";

const FIXTURE = path.join(import.meta.dir, "fixtures", "code", "typescript");
const FAKE_SERVER = path.join(import.meta.dir, "fixtures", "code", "fake-lsp.ts");

/** The error a call fails with; a call that succeeds fails the test. */
async function failure(promise: Promise<unknown>): Promise<LspError | CodeIntelligenceError> {
  try {
    await promise;
  } catch (error) {
    return error as LspError | CodeIntelligenceError;
  }
  throw new Error("Expected the call to fail.");
}

describe("framing", () => {
  const messages = [
    { jsonrpc: "2.0", id: 1, result: { text: "plain" } },
    { jsonrpc: "2.0", method: "note", params: { text: "wide: 😀 é 中" } },
    { jsonrpc: "2.0", id: 2, result: null },
  ];
  const bytes = () => {
    const parts = messages.map(frame);
    const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.byteLength;
    }
    return all;
  };

  test("a frame's Content-Length counts the body's UTF-8 bytes", () => {
    const text = new TextDecoder().decode(frame(messages[1]!));
    const [header, body] = text.split("\r\n\r\n");
    expect(header).toBe(`Content-Length: ${new TextEncoder().encode(body).byteLength}`);
    expect(JSON.parse(body!)).toEqual(messages[1]!);
  });

  test("messages joined in one chunk all come out, in order", () => {
    expect(new FrameReader().push(bytes())).toEqual(messages);
  });

  test("a stream split at every byte, inside headers and multi-byte characters, gives the same messages", () => {
    const reader = new FrameReader();
    const out = [];
    for (const byte of bytes()) out.push(...reader.push(new Uint8Array([byte])));
    expect(out).toEqual(messages);
  });

  test("chunks of uneven sizes give the same messages", () => {
    const all = bytes();
    const reader = new FrameReader();
    const out = [];
    for (let at = 0, size = 1; at < all.byteLength; at += size, size = (size * 7) % 23 || 5) out.push(...reader.push(all.subarray(at, at + size)));
    expect(out).toEqual(messages);
  });

  test("a header with other fields still reads", () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 9, result: 1 });
    const raw = new TextEncoder().encode(`Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: ${body.length}\r\n\r\n${body}`);
    expect(new FrameReader().push(raw)).toEqual([{ jsonrpc: "2.0", id: 9, result: 1 }]);
  });
});

describe("positions and URIs", () => {
  const text = 'const a = "😀😀", b = 1;\r\nnext\n';

  test("a column in code points becomes a UTF-16 character, and back", () => {
    // `b` is the 17th character as read, after the 18th UTF-16 unit.
    expect(toLspPosition(text, { line: 1, column: 17 })).toEqual({ line: 0, character: 18 });
    expect(fromLspPosition(text, { line: 0, character: 18 })).toEqual({ line: 1, column: 17 });
    expect(toLspPosition(text, { line: 2, column: 1 })).toEqual({ line: 1, character: 0 });
  });

  test("a column past the line's end is its end", () => {
    expect(toLspPosition(text, { line: 2, column: 99 })).toEqual({ line: 1, character: 4 });
  });

  test("edits preserve mixed newlines and reject stale or overlapping positions", () => {
    const replace = (line: number, first: number, last: number) => ({
      start: { line, column: first }, end: { line, column: last }, newText: "done",
    });
    const mixed = "💡one\r\ntwo\rthree\nfour";
    expect(applyEdits(mixed, [replace(4, 1, 5), replace(1, 2, 5), replace(3, 1, 6)])).toBe("💡done\r\ntwo\rdone\ndone");
    expect(() => applyEdits(mixed, [replace(9, 1, 2)])).toThrow("outside the file");
    expect(() => applyEdits(mixed, [replace(2, 1, 8)])).toThrow("outside the line");
    expect(() => applyEdits(mixed, [replace(4, 1, 4), replace(4, 3, 5)])).toThrow("overlapping");
  });

  test("edits apply by the model's positions in the original file", () => {
    const edited = applyEdits(text, [
      { start: { line: 1, column: 17 }, end: { line: 1, column: 18 }, newText: "bee" },
      { start: { line: 2, column: 1 }, end: { line: 2, column: 5 }, newText: "after" },
    ]);
    expect(edited).toBe('const a = "😀😀", bee = 1;\r\nafter\n');
  });

  test("a URI with an encoded drive letter is a path", () => {
    if (process.platform !== "win32") return;
    expect(uriToPath("file:///d%3A/Git/x/a.ts")).toBe("D:\\Git\\x\\a.ts");
    expect(uriToPath(pathToUri("C:\\a b\\c.ts"))).toBe("C:\\a b\\c.ts");
  });
});

describe("finding TypeScript", () => {
  let empty: string;
  beforeAll(() => {
    empty = mkdtempSync(path.join(tmpdir(), "qm-lsp-empty-"));
  });
  afterAll(() => rmSync(empty, { recursive: true, force: true }));

  test("a folder is TypeScript by its tsconfig, jsconfig or package.json", () => {
    expect(hasTypeScript(FIXTURE)).toBe(true);
    expect(hasTypeScript(empty)).toBe(false);
    expect(typescriptAdapter(empty)).toBeNull();
    writeFileSync(path.join(empty, "package.json"), JSON.stringify({ devDependencies: { typescript: "^5.9.0" } }));
    expect(hasTypeScript(empty)).toBe(true);
  });

  test("the project's own TypeScript 7 is preferred; a folder without one gets the harness's", async () => {
    const own = await findTypeScriptServer(FIXTURE);
    expect(own?.source).toBe("project");
    expect(own?.version).toMatch(/^7\./);
    const fallback = await findTypeScriptServer(empty);
    expect(fallback?.source).toBe("harness");
    expect(fallback?.exe).toBe(own!.exe);
  });
});

describe("the TypeScript 7 language server on the fixture", () => {
  let root: string;
  let ts: LspAdapter;
  const file = (name: string) => path.join(root, "src", name);
  const at = (locations: CodeLocation[]) =>
    locations.map((l) => `${path.basename(l.file)}:${l.start.line}:${l.start.column}-${l.end.line}:${l.end.column}`).sort();

  beforeAll(async () => {
    root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "qm-lsp-")));
    cpSync(FIXTURE, root, { recursive: true });
    ts = typescriptAdapter(root)!;
    await ts.client();
  });
  afterAll(async () => {
    await ts.stop();
    rmSync(root, { recursive: true, force: true });
  });

  test("starts in well under the request timeout", () => {
    expect(ts.startupMs).toBeGreaterThan(0);
    expect(ts.startupMs).toBeLessThan(10_000);
  });

  test("definition across files", async () => {
    expect(at(await ts.definition(file("main.ts"), 4, 13))).toEqual(["shapes.ts:5:17-5:23"]);
    expect(at(await ts.definition(file("main.ts"), 5, 13))).toEqual(["totals.ts:3:17-3:26"]);
    const [found] = await ts.definition(file("main.ts"), 4, 13);
    expect(found!.file).toBe(file("shapes.ts"));
  });

  test("a relative path is the root's", async () => {
    expect(at(await ts.definition(path.join("src", "main.ts"), 4, 13))).toEqual(["shapes.ts:5:17-5:23"]);
  });

  test("columns count code points, not UTF-16 units", async () => {
    // `areaOf` on emoji.ts line 4 is at column 28 as read; LSP puts it at character 29.
    expect(at(await ts.definition(file("emoji.ts"), 4, 28))).toEqual(["shapes.ts:5:17-5:23"]);
  });

  test("references in every file, the declaration included", async () => {
    expect(at(await ts.references(file("shapes.ts"), 5, 17))).toEqual([
      "broken.ts:2:10-2:16",
      "broken.ts:4:23-4:29",
      "emoji.ts:1:10-1:16",
      "emoji.ts:4:28-4:34",
      "main.ts:1:10-1:16",
      "main.ts:4:13-4:19",
      "shapes.ts:5:17-5:23",
      "totals.ts:1:10-1:16",
      "totals.ts:4:48-4:54",
    ]);
    // Without declarations TypeScript also leaves out each import, which declares a local name.
    expect(at(await ts.references(file("shapes.ts"), 5, 17, { includeDeclaration: false }))).toEqual([
      "broken.ts:4:23-4:29",
      "emoji.ts:4:28-4:34",
      "main.ts:4:13-4:19",
      "totals.ts:4:48-4:54",
    ]);
  });

  test("diagnostics name the deliberate error and its position", async () => {
    const found = await ts.diagnostics(file("broken.ts"));
    expect(found).toEqual([
      {
        file: file("broken.ts"),
        start: { line: 4, column: 7 },
        end: { line: 4, column: 12 },
        severity: "error",
        message: "Type 'number' is not assignable to type 'string'.",
        code: 2322,
        source: "ts",
      },
    ]);
    expect(await ts.diagnostics(file("main.ts"))).toEqual([]);
  });

  test("diagnostics with no file cover the project, and find only that error", async () => {
    const found = await ts.diagnostics();
    expect(found.map((d) => `${path.basename(d.file)}:${d.start.line}:${d.start.column} TS${d.code}`)).toEqual(["broken.ts:4:7 TS2322"]);
  });

  test("rename gives edits in every file and writes none of them", async () => {
    const before = Object.fromEntries(["shapes.ts", "totals.ts", "main.ts", "broken.ts", "emoji.ts"].map((n) => [n, readFileSync(file(n), "utf8")]));
    const edits = await ts.rename(file("main.ts"), 4, 13, "squareArea");
    expect(edits.map((e) => path.basename(e.file)).sort()).toEqual(["broken.ts", "emoji.ts", "main.ts", "shapes.ts", "totals.ts"]);
    for (const { file: name, edits: list } of edits) {
      const text = readFileSync(name, "utf8");
      expect(text).toBe(before[path.basename(name)]!);
      const renamed = applyEdits(text, list);
      expect(renamed).not.toContain("areaOf");
      expect(renamed).toContain("squareArea");
    }
    const main = edits.find((e) => path.basename(e.file) === "main.ts")!;
    expect(main.edits).toEqual([
      { start: { line: 1, column: 10 }, end: { line: 1, column: 16 }, newText: "squareArea" },
      { start: { line: 4, column: 13 }, end: { line: 4, column: 19 }, newText: "squareArea" },
    ]);
  });

  test("renaming what cannot be renamed is refused", async () => {
    // Line 3 is empty. (On a `const` keyword TypeScript 7 renames the variable it declares.)
    const refused = await failure(ts.rename(file("main.ts"), 3, 1, "x"));
    expect(refused).toBeInstanceOf(CodeIntelligenceError);
    expect(refused.kind).toBe("refused");
    expect(refused.message).toContain("You cannot rename this element");
  });

  test("a file changed on disk is sent again before the next request", async () => {
    const totals = file("totals.ts");
    const original = readFileSync(totals, "utf8");
    try {
      writeFileSync(totals, `${original}\nexport const wrong: number = "four";\n`);
      const found = await ts.diagnostics(totals);
      expect(found.map((d) => `${d.start.line}:${d.start.column} TS${d.code}`)).toEqual(["7:14 TS2322"]);
      writeFileSync(path.join(root, "src", "main.ts"), `// a new first line\n${readFileSync(file("main.ts"), "utf8")}`);
      expect(at(await ts.definition(file("main.ts"), 5, 13))).toEqual(["shapes.ts:5:17-5:23"]);
    } finally {
      writeFileSync(totals, original);
      writeFileSync(file("main.ts"), readFileSync(path.join(FIXTURE, "src", "main.ts"), "utf8"));
    }
    expect(await ts.diagnostics(totals)).toEqual([]);
  });

  test("a file the server never opened is seen at once when named as changed", async () => {
    const late = file("late.ts");
    try {
      writeFileSync(late, 'import { areaOf } from "./shapes";\n\nexport const late = areaOf({ side: 5 });\n');
      ts.filesChanged([{ file: late, change: "created" }]);
      expect(at(await ts.references(file("shapes.ts"), 5, 17))).toContain("late.ts:3:21-3:27");
    } finally {
      rmSync(late);
      ts.filesChanged([{ file: late, change: "deleted" }]);
    }
    expect(at(await ts.references(file("shapes.ts"), 5, 17)).filter((l) => l.startsWith("late.ts"))).toEqual([]);
  });

  test("a crashed server is reported, and the next call starts a new one", async () => {
    const client = await ts.client();
    const pid = client.pid;
    process.kill(pid);
    const failed = await failure(client.request("textDocument/hover", {}));
    // The kill may land before or after the request is written; either way it fails as a crash.
    expect(failed).toBeInstanceOf(LspError);
    expect(failed.kind).toBe("crashed");
    expect(failed.message).toContain("exited unexpectedly");
    expect(client.status).toBe("crashed");
    expect(at(await ts.definition(file("main.ts"), 4, 13))).toEqual(["shapes.ts:5:17-5:23"]);
    expect((await ts.client()).pid).not.toBe(pid);
  });
});

describe("the client's lifecycle, on a stand-in server", () => {
  const start = (options: Partial<Parameters<typeof LspClient.start>[0]> = {}) =>
    LspClient.start({ command: [process.execPath, FAKE_SERVER], root: import.meta.dir, languageIds: {}, ...options });

  test("a server that exits on its own fails what waits on it, naming its exit code and stderr", async () => {
    const client = await start();
    const failed = await failure(client.request("test/crash", {}));
    expect(failed).toBeInstanceOf(LspError);
    expect(failed.kind).toBe("crashed");
    expect(failed.message).toContain("exit code 3");
    expect(failed.message).toContain("fake server: going down");
    expect(client.status).toBe("crashed");
    const later = await failure(client.request("anything", {}));
    expect(later.kind).toBe("crashed");
  });

  test("a stopped server ends cleanly and refuses later requests", async () => {
    const client = await start();
    const started = performance.now();
    await client.stop();
    expect(performance.now() - started).toBeLessThan(2000);
    expect(client.status).toBe("stopped");
    const refused = await failure(client.request("anything", {}));
    expect(refused.kind).toBe("stopped");
  });

  test("concurrent shutdown shares one exit even when the server closes during shutdown", async () => {
    const client = await start({ command: [process.execPath, FAKE_SERVER, "--exit-on-shutdown"] });
    const pending = failure(client.request("test/hang", {}));
    const stopping = client.stop();
    expect(client.stop()).toBe(stopping);
    await stopping;
    expect((await pending).kind).toBe("stopped");
    expect(client.status).toBe("stopped");
  });

  test("a request with no answer times out", async () => {
    const client = await start({ requestTimeoutMs: 200 });
    try {
      const failed = await failure(client.request("test/hang", {}));
      expect(failed.kind).toBe("timeout");
      expect(client.status).toBe("running");
    } finally {
      await client.stop();
    }
  });

  test("an executable that does not exist cannot start", async () => {
    const failed = await failure(LspClient.start({ command: [path.join(import.meta.dir, "no-such-server.exe")], root: import.meta.dir, languageIds: {} }));
    expect(failed).toBeInstanceOf(LspError);
    expect(failed.kind).toBe("start");
  });

  test("a server that only pushes diagnostics is waited for, and its last push kept for an unchanged file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "qm-lsp-push-"));
    const adapter = new LspAdapter({
      language: "Fake",
      root: dir,
      server: async () => ({ command: [process.execPath, FAKE_SERVER], root: dir, languageIds: { ".ts": "typescript" } }),
      projectFiles: async () => [],
    });
    try {
      writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
      const first = await adapter.diagnostics("a.ts");
      expect(first.map((d) => `${d.severity} ${d.message} at ${d.start.line}:${d.start.column}`)).toEqual(["warning version 1 at 1:1"]);
      const started = performance.now();
      expect((await adapter.diagnostics("a.ts"))[0]!.message).toBe("version 1");
      expect(performance.now() - started).toBeLessThan(1000);
      writeFileSync(path.join(dir, "a.ts"), "export const a = 2;\n");
      expect((await adapter.diagnostics("a.ts"))[0]!.message).toBe("version 2");
    } finally {
      await adapter.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an adapter with no server says so on every call", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "qm-lsp-none-"));
    try {
      mkdirSync(path.join(dir, "src"));
      writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
      const adapter = new LspAdapter({
        language: "TypeScript",
        root: dir,
        server: async () => ({ unavailable: "No TypeScript 7 language server." }),
        projectFiles: async () => [],
      });
      for (let i = 0; i < 2; i++) {
        const failed = await failure(adapter.definition("src/a.ts", 1, 14));
        expect(failed).toBeInstanceOf(CodeIntelligenceError);
        expect(failed.kind).toBe("unavailable");
        expect(failed.message).toBe("No TypeScript 7 language server.");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("one server per folder in a process", () => {
  test("adapters over the same root and command share one server, which stops when the last lets go", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "qm-lsp-shared-"));
    const other = mkdtempSync(path.join(tmpdir(), "qm-lsp-other-"));
    const make = (root: string) =>
      new LspAdapter({
        language: "Fake",
        root,
        server: async () => ({ command: [process.execPath, FAKE_SERVER], root, languageIds: { ".ts": "typescript" } }),
        projectFiles: async () => [],
      });
    const [chief, worker, elsewhere] = [make(dir), make(dir), make(other)];
    try {
      const [a, b, c] = await Promise.all([chief.client(), worker.client(), elsewhere.client()]);
      expect(b).toBe(a);
      expect(c).not.toBe(a);
      await chief.stop();
      expect(a.status).toBe("running");
      writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
      expect((await worker.diagnostics("a.ts"))[0]!.message).toBe("version 1");
      await worker.stop();
      expect(a.status).toBe("stopped");
      // A new adapter after that starts a server of its own again.
      const later = make(dir);
      const d = await later.client();
      expect(d).not.toBe(a);
      await later.stop();
    } finally {
      await Promise.all([chief.stop(), worker.stop(), elsewhere.stop()]);
      rmSync(dir, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });
});
