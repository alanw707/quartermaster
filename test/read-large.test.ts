import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { textSha256 } from "../src/checkpoints/seen.ts";
import { LARGE_FILE_BYTES, LARGE_FILE_LINES, linesOf, readTool } from "../src/tools/read.ts";

// `read` of a file above LARGE_FILE_BYTES streams it: a ranged read gives exactly what `linesOf` gives of the
// whole text, with the same whole-file hash; a read without a limit gets the first lines and says so. A NUL
// near the start is a binary file, refused.

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-read-large-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map((c) => c.text ?? "").join("");

function large(name: string, ending: string): string {
  // Multi-byte characters across chunk boundaries, a BOM, CRLF lines and a long one.
  const lines = Array.from({ length: 60_000 }, (_, i) => (i === 40_000 ? "é".repeat(150_000) : `line ${i} — ünïcödé ${"x".repeat(i % 50)}\r`));
  const text = "﻿" + lines.join("\n") + ending;
  writeFileSync(join(root, name), text);
  expect(Buffer.byteLength(text)).toBeGreaterThan(LARGE_FILE_BYTES);
  return text;
}

test("a ranged read of a large file is what the whole text gives, with the whole file's hash", async () => {
  const read = readTool({ cwd: root });
  for (const ending of ["\n", "", "\n\n"]) {
    const text = large("big.log", ending);
    for (const [offset, limit] of [[1, 20], [59_990, 20], [30_000, 5], [70_000, 3]] as const) {
      const result = await read.execute("r", { path: "big.log", offset, limit });
      expect(textOf(result)).toBe(linesOf(text, offset, limit));
      expect(result.details).toEqual({ fileSha256: textSha256(Buffer.from(text)) });
    }
    // A line too long to show whole is cut, saying how much was left out.
    const long = textOf(await read.execute("r", { path: "big.log", offset: 40_001, limit: 1 }));
    expect(long).toBe(`40001\t${"é".repeat(100_000)}... [50000 more characters]\n[lines 40001-40001 of ${linesOf(text, 1, 1).match(/of (\d+)/)![1]}]`);
  }
});

test("a read of a large file without a limit gets its first lines and is told how to read others", async () => {
  const text = large("big.log", "\n");
  const read = readTool({ cwd: root });
  const whole = textOf(await read.execute("r", { path: "big.log" }));
  const expected = linesOf(text, 1, LARGE_FILE_LINES).replace(/\]$/, "");
  expect(whole.startsWith(expected)).toBe(true);
  expect(whole.slice(expected.length)).toMatch(/^; the file is \d+\.\d MB, so a read without a limit returns 2000 lines: give offset and limit for others\]$/);
  // Near the end, fewer than the limit are left: no note.
  expect(textOf(await read.execute("r", { path: "big.log", offset: 59_500 }))).toBe(linesOf(text, 59_500, undefined));
});

test("a file with a NUL near its start is refused as binary; a small text file reads as it did", async () => {
  writeFileSync(join(root, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  writeFileSync(join(root, "small.txt"), "one\ntwo\n");
  const read = readTool({ cwd: root });
  await expect(read.execute("r", { path: "image.png" })).rejects.toThrow("image.png is a binary file (7 bytes, a NUL byte near its start); read shows text only.");
  expect(textOf(await read.execute("r", { path: "small.txt" }))).toBe("one\ntwo\n");
  expect(textOf(await read.execute("r", { path: "small.txt", offset: 2 }))).toBe("2\ttwo\n[lines 2-2 of 2]");
  await expect(read.execute("r", { path: "missing.txt" })).rejects.toThrow("File not found: missing.txt");
  await expect(read.execute("r", { path: "." })).rejects.toThrow("Not a file but a folder: .");
});

test("a large file with bytes that are not UTF-8 is hashed as its decoded text, as a small one is", async () => {
  const bytes = Buffer.concat([Buffer.from("ok\n".repeat(800_000)), Buffer.from([0xff, 0xc3, 0x0a]), Buffer.from("é\n"), Buffer.from([0xe2, 0x82])]);
  writeFileSync(join(root, "bad.txt"), bytes);
  const result = await readTool({ cwd: root }).execute("r", { path: "bad.txt", offset: 800_001, limit: 5 });
  expect(result.details).toEqual({ fileSha256: textSha256(bytes) });
  expect(textOf(result)).toBe(linesOf(bytes.toString("utf8"), 800_001, 5));
});

test("read allows only top-level user .github Markdown outside the project", async () => {
  const saved = process.env.QM_COPILOT_HOME;
  process.env.QM_COPILOT_HOME = join(root, ".copilot");
  try {
    const folder = join(root, ".github");
    mkdirSync(join(folder, "notes"), { recursive: true });
    const read = readTool({ cwd: join(root, "work") });
    for (const name of ["coding-standards.md", "AGENTS.md", "secret.txt", "notes/private.md"]) {
      const path = join(folder, name);
      writeFileSync(path, "instructions");
      const result = read.execute("r", { path });
      if (name === "secret.txt" || name.includes("/")) await expect(result).rejects.toThrow("outside");
      else expect(textOf(await result)).toBe("instructions");
    }
  } finally {
    if (saved === undefined) delete process.env.QM_COPILOT_HOME;
    else process.env.QM_COPILOT_HOME = saved;
  }
});
