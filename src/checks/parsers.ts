import type { CheckFormat } from "./config.ts";

/**
 * Per-test results (milestone nine, ticket 04): a check that names a `format`
 * has its whole output read for the tests it ran, so the verdict can tell a
 * new failing test from one already failing at the start, per test rather
 * than per check. Pure; each parser reads what it recognizes and ignores the
 * rest, so empty or garbled output gives no tests, never an error.
 *
 *   - `bun`: bun test's `(pass) name` and `(fail) name` lines (`✓`/`✗` where it draws them);
 *   - `tap`: TAP's `ok N - name` and `not ok N - name`, subtests at any indent, `# SKIP` and `# TODO` left out;
 *   - `junit`: JUnit XML's `<testcase>`, failing when it holds a `<failure>` or `<error>`, `<skipped>` left out.
 *
 * A test named more than once (bun repeats its failures in a summary) counts
 * once, failing if any line says it failed. Tests keep the order they first appeared in.
 */

/** One test as a `check_run` records it. */
export type TestResult = { name: string; passed: boolean };

/** Colours and cursor moves a terminal reporter may leave in its output. */
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** Results in first-seen order, a name seen failing once staying failed. */
function collect(): { add: (name: string, passed: boolean) => void; results: () => TestResult[] } {
  const seen = new Map<string, boolean>();
  return {
    add(name, passed) {
      const trimmed = name.trim();
      if (!trimmed) return;
      seen.set(trimmed, (seen.get(trimmed) ?? true) && passed);
    },
    results: () => [...seen].map(([name, passed]) => ({ name, passed })),
  };
}

/** bun test's lines: `(pass) math > adds [0.12ms]`, `(fail) math > subtracts [1.00ms]`, or `✓`/`✗` in their place. */
export function parseBun(output: string): TestResult[] {
  const found = collect();
  for (const line of output.replace(ANSI, "").split(/\r?\n/)) {
    const match = /^\s*(\(pass\)|\(fail\)|✓|✗)\s+(.+?)(?:\s+\[\d+(?:\.\d+)?m?s\])?\s*$/.exec(line);
    if (match) found.add(match[2]!, match[1] === "(pass)" || match[1] === "✓");
  }
  return found.results();
}

/** TAP's test lines, at any indent: `ok 1 - name`, `not ok 2 - name # TODO`. A test without a name is named by its number. */
export function parseTap(output: string): TestResult[] {
  const found = collect();
  for (const line of output.replace(ANSI, "").split(/\r?\n/)) {
    const match = /^\s*(not ok|ok)\b(?:\s+(\d+))?(?:\s*-)?\s*(.*)$/.exec(line);
    if (!match) continue;
    let name = match[3]!;
    // A directive after an unescaped `#`: SKIP and TODO are not results.
    const at = name.search(/(?<!\\)#/);
    if (at >= 0) {
      if (/^(skip|todo)/i.test(name.slice(at + 1).trim())) continue;
      name = name.slice(0, at);
    }
    name = name.replace(/\\#/g, "#").trim();
    found.add(name || (match[2] ? `test ${match[2]}` : ""), match[1] === "ok");
  }
  return found.results();
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** XML's entities in an attribute's value. */
function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (whole, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1]!.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

/** A tag's attributes, by name. */
function attributes(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) found[match[1]!] = unescapeXml(match[2] ?? match[3] ?? "");
  return found;
}

/**
 * JUnit XML's `<testcase name="..." classname="...">`: named `classname > name` when it has a class other
 * than its name; failing with a `<failure>` or `<error>` inside, left out with `<skipped>`.
 */
export function parseJunit(output: string): TestResult[] {
  const found = collect();
  const xml = output.replace(/<!--[\s\S]*?-->/g, "");
  for (const match of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase\s*>)/g)) {
    const { name, classname } = attributes(match[1]!);
    if (!name) continue;
    const body = match[2] ?? "";
    if (/<skipped\b/.test(body)) continue;
    found.add(classname && classname !== name ? `${classname} > ${name}` : name, !/<(failure|error)\b/.test(body));
  }
  return found.results();
}

/** The tests a check's output names in its `format`; undefined for `none`, which reads the exit code only. Pure. */
export function parseTests(format: CheckFormat, output: string): TestResult[] | undefined {
  switch (format) {
    case "bun":
      return parseBun(output);
    case "tap":
      return parseTap(output);
    case "junit":
      return parseJunit(output);
    case "none":
      return undefined;
  }
}
