/**
 * Checks the module graph of src/: `bun scripts/check-imports.ts`.
 *
 * Fails when a module that must stay light can reach one it must not load at
 * run time (a history worker must never load the runner), when any runtime
 * import cycle exists, or when any cycle exists counting type-only imports. Runtime edges are what Bun's transpiler keeps: static
 * imports and re-exports, and `require` calls; type-only imports are dropped,
 * as they are at run time. Dynamic `import()`s count for reachability (they
 * still load the module) but not for cycles (they never run during a module's
 * evaluation, so they cannot see it half-initialised).
 *
 * Type-only cycles do no harm at run time, but they leave no clear direction
 * between the modules in them; a type two modules share goes in a types module
 * of its own (session-types.ts, session-options.ts, permission-types.ts, ...),
 * re-exported where it used to live. The type graph is every `from "..."` and
 * `import("...")` as written, less the dynamic imports Bun keeps (those load a
 * module later, so they close no cycle). `--types` lists the type-only cycles
 * even when there are none, for reading.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = join(import.meta.dir, "..");
const src = join(root, "src");

/** Modules that must not reach the others at run time, by path under the repository. */
const FORBIDDEN: { from: string; to: string; why: string }[] = [
  { from: "src/serve/history-worker.ts", to: "src/runner.ts", why: "a history worker reads records; it never runs a session" },
  { from: "src/serve/history-worker.ts", to: "src/gateway.ts", why: "a history worker never talks to a provider" },
  { from: "src/settings.ts", to: "src/gateway.ts", why: "reading settings must not load Pi's provider layer" },
  { from: "src/checks/config.ts", to: "src/browser/session-browser.ts", why: "reading check settings must not load the browser" },
];

type Edge = { to: string; dynamic: boolean };

function sources(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sources(path));
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) files.push(path);
  }
  return files;
}

const key = (path: string) => relative(root, path).replaceAll("\\", "/");

/** A relative specifier as a file under the repository, or undefined for a package or an asset. */
function resolveLocal(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const path = resolve(dirname(from), specifier);
  if (!/\.tsx?$/.test(path)) return undefined;
  return key(path);
}

const transpilers = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };

export function runtimeGraph(): Map<string, Edge[]> {
  const graph = new Map<string, Edge[]>();
  for (const file of sources(src)) {
    // A shebang line is not TypeScript the transpiler takes.
    const text = readFileSync(file, "utf8").replace(/^#!.*/, "");
    const transpiler = file.endsWith(".tsx") ? transpilers.tsx : transpilers.ts;
    const edges: Edge[] = [];
    for (const { kind, path } of transpiler.scanImports(text)) {
      const to = resolveLocal(file, path);
      if (to) edges.push({ to, dynamic: kind === "dynamic-import" });
    }
    graph.set(key(file), edges);
  }
  return graph;
}

/**
 * Every edge, type-only imports included: `from "..."` and `import("...")` as written. An `import("...")`
 * that `runtime` holds as a dynamic import (`await import(...)`, which loads the module later) is left out
 * unless the module also imports it statically or by type.
 */
export function allImportsGraph(runtime: Map<string, Edge[]> = runtimeGraph()): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  for (const file of sources(src)) {
    const text = readFileSync(file, "utf8");
    const from = key(file);
    const dynamic = new Set((runtime.get(from) ?? []).filter((edge) => edge.dynamic).map((edge) => edge.to));
    const edges = new Set<string>();
    for (const match of text.matchAll(/(\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)) {
      const to = resolveLocal(file, match[2]!);
      if (!to) continue;
      if (match[1]!.trimStart().startsWith("import") && match[1]!.includes("(") && dynamic.has(to)) continue;
      edges.add(to);
    }
    graph.set(from, [...edges]);
  }
  return graph;
}

/** The path from `from` to `to` over `graph`, or undefined when `to` cannot be reached. */
export function pathBetween(graph: Map<string, string[]>, from: string, to: string): string[] | undefined {
  const previous = new Map<string, string>([[from, ""]]);
  const queue = [from];
  while (queue.length > 0) {
    const at = queue.shift()!;
    if (at === to) {
      const path = [at];
      for (let step = previous.get(at)!; step; step = previous.get(step)!) path.unshift(step);
      return path;
    }
    for (const next of graph.get(at) ?? []) {
      if (!previous.has(next)) {
        previous.set(next, at);
        queue.push(next);
      }
    }
  }
  return undefined;
}

/** The strongly connected components of more than one module (or a module importing itself): each a cycle. */
export function cycles(graph: Map<string, string[]>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  const visit = (node: string) => {
    indices.set(node, index);
    low.set(node, index);
    index++;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!indices.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node)!, low.get(next)!));
      } else if (onStack.has(next)) low.set(node, Math.min(low.get(node)!, indices.get(next)!));
    }
    if (low.get(node) === indices.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1 || (graph.get(node) ?? []).includes(node)) found.push(component.sort());
    }
  };
  for (const node of graph.keys()) if (!indices.has(node)) visit(node);
  return found.sort((a, b) => b.length - a.length);
}

if (import.meta.main) {
  const graph = runtimeGraph();
  const loads = new Map([...graph].map(([file, edges]) => [file, edges.map((edge) => edge.to)]));
  const evaluated = new Map([...graph].map(([file, edges]) => [file, edges.filter((edge) => !edge.dynamic).map((edge) => edge.to)]));
  const problems: string[] = [];
  for (const { from, to, why } of FORBIDDEN) {
    if (!graph.has(from)) problems.push(`${from} does not exist; update FORBIDDEN in scripts/check-imports.ts`);
    const path = pathBetween(loads, from, to);
    if (path) problems.push(`${from} reaches ${to} (${why}):\n    ${path.join("\n    -> ")}`);
  }
  for (const cycle of cycles(evaluated)) problems.push(`runtime import cycle of ${cycle.length} modules:\n    ${cycle.join("\n    ")}`);
  const runtimeCycles = new Set(cycles(evaluated).map((cycle) => cycle.join()));
  const typeCycles = cycles(allImportsGraph(graph));
  if (process.argv.includes("--types")) {
    console.log(`${typeCycles.length} cycles counting type-only imports:`);
    for (const cycle of typeCycles) console.log(`  ${cycle.length} modules: ${cycle.join(", ")}`);
  }
  // A runtime cycle is reported above; any other cycle is made by type-only imports.
  for (const cycle of typeCycles) if (!runtimeCycles.has(cycle.join())) {
    problems.push(`import cycle of ${cycle.length} modules, counting type-only imports (move the shared types into a types module):\n    ${cycle.join("\n    ")}`);
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`check-imports: ${problem}`);
    process.exit(1);
  }
  console.log(`check-imports: ${graph.size} modules, no forbidden paths, no import cycles (type-only ones included).`);
}
