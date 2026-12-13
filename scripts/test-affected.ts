/** Fast local feedback. The full CI matrix remains authoritative for dynamic calls. */
import { readFileSync } from "node:fs";
import { dirname, normalize, resolve } from "node:path";

const git = (...args: string[]) => {
  const result = Bun.spawnSync(["git", ...args], { cwd: resolve(import.meta.dir, "..") });
  if (result.exitCode) throw new Error(result.stderr.toString());
  return result.stdout.toString().trimEnd();
};

export function affected(changes: string[], files: string[], deep = false): string[] {
  const tests = files.filter(f => /^test\/.*\.test\.tsx?$/.test(f));
  const selected = new Set<string>();
  const add = (pattern: RegExp) => tests.filter(t => pattern.test(t)).forEach(t => selected.add(t));
  const pending = new Set(changes.map(f => normalize(f).replaceAll("\\", "/")));
  if (pending.size === 0) return [];
  const original = new Set(pending);
  const users = new Map<string, string[]>();
  const ts = new Bun.Transpiler({ loader: "ts" });
  const tsx = new Bun.Transpiler({ loader: "tsx" });
  for (const f of files) {
    if (!/\.[cm]?[jt]sx?$/.test(f) || f.startsWith("test/fixtures/")) continue;
    const scanner = f.endsWith(".tsx") ? tsx : ts;
    for (const { path } of scanner.scanImports(readFileSync(f, "utf8").replace(/^#!.*/, ""))) {
      if (!path.startsWith(".")) continue;
      const dependency = normalize(dirname(f) + "/" + path).replaceAll("\\", "/");
      if (!users.has(dependency)) users.set(dependency, []);
      users.get(dependency)!.push(f);
    }
  }
  // Several suites start a separate CLI or WebView, invisible to import tracing.
  for (const f of changes) {
    if (/^(README\.md|docs\/.*\.md)$/.test(f)) continue;
    if (/^(prompts\/|AGENTS\.md|src\/(prompts|prompt-preview|memory\/))/.test(f))
      add(/\/(prompts|memory|serve-settings|ui-settings-extensible|tool-budget|skills-session)\.test/);
    if (/^ui\//.test(f)) add(/\/ui(-layout)?\.test/);
    if (/inspector/.test(f)) add(/\/serve-inspector(-wires)?\.test/);
    if (/^(src\/serve\/|src\/runner|src\/cli)/.test(f)) add(/\/(runner-events|serve-settings|desktop-run)\.test/);
    if (/^src\/tools\//.test(f)) add(/\/(tool-budget|prompts)\.test/);
    const name = f.split("/").pop()!.replace(/\.[^.]+$/, "");
    for (const t of tests) if (t.endsWith("/" + name + ".test.ts") || t.endsWith("/ui-" + name + ".test.ts")) selected.add(t);
    if (!users.get(f)?.some(t => tests.includes(t)) && !tests.includes(f) && !f.startsWith("test/")) add(/\/(prompts|tool-budget)\.test/);
  }
  for (const f of pending) {
    if (tests.includes(f)) selected.add(f);
    for (const user of users.get(f) ?? []) {
      if (!deep && (!original.has(f) || !tests.includes(user))) continue;
      pending.add(user);
    }
  }
  return [...selected].sort();
}

if (import.meta.main) {
  process.chdir(resolve(import.meta.dir, ".."));
  const args = Bun.argv.slice(2);
  const list = args.includes("--list");
  const manual = args.filter(x => x !== "--list" && x !== "--deep");
  const split = (s: string) => s.split("\0").filter(Boolean);
  const base = Bun.spawnSync(["git", "merge-base", "HEAD", "origin/main"]).stdout.toString().trim() || "HEAD";
  const untracked = split(git("ls-files", "--others", "--exclude-standard", "-z"));
  const changes = manual.length ? manual.map(f => f.replaceAll("\\", "/").replace(/^\.\//, "")) :
    [...split(git("diff", "--name-only", "--no-renames", "-z", base)), ...untracked];
  const removed = new Set(split(git("ls-files", "--deleted", "-z")));
  const files = [...split(git("ls-files", "-z")), ...untracked].filter(f => !removed.has(f));
  const selected = affected(changes, files, args.includes("--deep"));
  console.log(selected.join("\n") || "No affected tests found.");
  if (!list && selected.length) {
    if (selected.length === files.filter(f => /^test\/.*\.test\.tsx?$/.test(f)).length)
      throw new Error("All tests affected. Use bun run test when a full run is intended.");
    const child = Bun.spawn([process.execPath, "test", "--timeout", "30000", ...selected.map(t => "./" + t)],
      { stdout: "inherit", stderr: "inherit", stdin: "inherit" });
    process.exitCode = await child.exited;
  }
}
