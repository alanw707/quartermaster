import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findTool } from "../src/tools/find.ts";
import { Gitignore } from "../src/tools/gitignore.ts";
import { grepTool } from "../src/tools/grep.ts";
import { globStart, walkFolder } from "../src/tools/walk.ts";

// The search tools called directly, without a session: grep's concurrent reads keep path order and stop at
// the cap, a glob's plain folders narrow the walk without changing what it finds, and the per-folder rules
// match as the per-entry ones did.

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-search-walk-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function files(tree: Record<string, string>): void {
  for (const [path, content] of Object.entries(tree)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map((c) => c.text ?? "").join("");

test("grep reads many files at once and still lists matches in path order, then stops at the cap", async () => {
  const tree: Record<string, string> = {};
  // Sizes differ so reads finish out of order.
  for (let i = 0; i < 120; i++) tree[`d${i % 7}/f${String(i).padStart(3, "0")}.txt`] = `${"x\n".repeat((i * 37) % 500)}hit ${i}\n`;
  files(tree);
  const grep = grepTool({ cwd: root });
  const all = textOf(await grep.execute("g", { pattern: "^hit" }));
  const shown = all.split("\n").map((line) => line.slice(0, line.indexOf(":")));
  expect(shown).toEqual(Object.keys(tree).sort());
  const capped = await grepTool({ cwd: root, outputCap: 600 }).execute("g", { pattern: "^hit" });
  const lines = textOf(capped).split("\n\n")[0]!.split("\n");
  expect(lines).toEqual(all.split("\n").slice(0, lines.length));
  expect(capped.details).toMatchObject({ capped: true, files: lines.length + 1, matches: lines.length });
});

test("a glob's plain folders are where the walk begins; what is found is the same", async () => {
  files({
    ".gitignore": "gen/\n",
    "pkg/a/one.ts": "needle\n",
    "pkg/a/deep/two.ts": "needle\n",
    "pkg/b/three.ts": "needle\n",
    "gen/x/four.ts": "needle\n",
    "Upper/five.ts": "needle\n",
  });
  expect(globStart(root, ".", "pkg/a/**/*.ts")).toBe("pkg/a");
  expect(globStart(root, ".", "*.ts")).toBe(".");
  expect(globStart(root, ".", "pkg/*/one.ts")).toBe("pkg");
  expect(globStart(root, ".", "{pkg,gen}/**")).toBe(".");
  expect(globStart(root, "pkg", "pkg/a/*.ts")).toBe("pkg/a");
  expect(globStart(root, "pkg/a", "pkg/**")).toBe("pkg/a");
  // Nothing can match: outside the start, ignored, missing, or named in another case.
  expect(globStart(root, "pkg", "gen/**")).toBeUndefined();
  expect(globStart(root, ".", "gen/x/*.ts")).toBeUndefined();
  expect(globStart(root, ".", "gen/x/*.ts", { gitignore: false })).toBe("gen/x");
  expect(globStart(root, ".", "nope/**")).toBeUndefined();
  expect(globStart(root, ".", "upper/*.ts")).toBeUndefined();

  const find = findTool({ cwd: root });
  expect(textOf(await find.execute("f", { pattern: "pkg/a/**/*.ts" }))).toBe("pkg/a/deep/two.ts\npkg/a/one.ts");
  expect(textOf(await find.execute("f", { pattern: "gen/x/*.ts" }))).toBe("No paths match gen/x/*.ts in ..");
  expect(textOf(await find.execute("f", { pattern: "upper/*.ts" }))).toBe("No paths match upper/*.ts in ..");
  const grep = grepTool({ cwd: root });
  expect(textOf(await grep.execute("g", { pattern: "needle", glob: "pkg/a/**" }))).toBe("pkg/a/deep/two.ts:1: needle\npkg/a/one.ts:1: needle");
  expect(textOf(await grep.execute("g", { pattern: "needle", path: "pkg", glob: "gen/**" }))).toBe("No matches for needle in pkg.");
});

test("each folder's rules come after its parents' and the last match wins, as before", async () => {
  files({
    ".gitignore": "*.log\n!keep.log\nbuild/\n",
    "src/.gitignore": "keep.log\n!*.tmp\n",
    "src/a.log": "",
    "src/keep.log": "",
    "keep.log": "",
    "src/x.tmp": "",
    "src/build/out.js": "",
    "src/deep/.gitignore": "!a.log\n",
    "src/deep/a.log": "",
    "src/deep/b.log": "",
  });
  const seen: string[] = [];
  await walkFolder(root, "", (entry) => void (entry.kind === "file" && seen.push(entry.path)));
  expect(seen.sort()).toEqual([".gitignore", "keep.log", "src/.gitignore", "src/deep/.gitignore", "src/deep/a.log", "src/x.tmp"]);
  const ignore = new Gitignore(root);
  expect(ignore.ignores("src/deep/a.log", false)).toBe(false);
  expect(ignore.ignores("src/deep/b.log", false)).toBe(true);
  expect(ignore.ignores("src/keep.log", false)).toBe(true);
  expect(ignore.ignores("src/build/out.js", false)).toBe(true);
  expect(ignore.rulesIn("src/deep/none")).toBe(ignore.rulesIn("src/deep"));
});
