import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Accepts docs/EXPORTS.md: a line for every function a file under src/ exports, naming the file and the function.

const root = join(import.meta.dir, "..");
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));

test("docs/EXPORTS.md has a line for every exported function, with its file", () => {
  const doc = join(root, "docs", "EXPORTS.md");
  expect(existsSync(doc)).toBe(true);
  const lines = readFileSync(doc, "utf8").split(/\r?\n/);
  const missing: string[] = [];
  for (const file of files(join(root, "src")).filter((f) => f.endsWith(".ts"))) {
    const path = relative(root, file).split("\\").join("/");
    for (const [, name] of readFileSync(file, "utf8").matchAll(/^export function (\w+)/gm)) {
      if (!lines.some((line) => line.includes(path) && new RegExp(`\\b${name}\\b`).test(line))) missing.push(`${path}: ${name}`);
    }
  }
  expect(missing).toEqual([]);
});
