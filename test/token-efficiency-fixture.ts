import { isFileOp } from "../src/tools/file-op.ts";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { runEvaluation, type SettingOverrides } from "../src/eval/run.ts";
import { makeRepo, REVISIONS, SUITE } from "../evals/token-efficiency/tasks/make-repo.ts";
import type { FakeProvider, Script } from "./fake-provider.ts";

/**
 * The token-efficiency suite (milestone 7B, ticket 06) over the fake provider: a scripted "model" that does each of
 * the four tasks right, call by call, as a careful model would (it runs the tests, reads, edits, runs them again),
 * so the trials end verified on the tasks' real checks. Usage is "measured": a request's input tokens are a quarter
 * of its bytes, so a change that makes requests smaller makes the run cheaper. The same script runs every arm:
 * the fake model does not react to a change, so a live comparison over it proves the plumbing, not the change.
 */

export const TE_MODEL = "claude-sonnet-4-5";

const git = (repo: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString();
};

type Call = { name: string; input: Record<string, unknown> };
const shell = (command: string): Call => ({ name: "shell", input: { command } });
const read = (path: string, offset?: number, limit?: number): Call => ({ name: "read", input: { path, ...(offset ? { offset, limit } : {}) } });
const edit = (path: string, oldText: string, newText: string): Call => ({ name: "edit", input: { path, oldText, newText } });

/** The function's line (from 1) in a file's text. */
const lineOf = (text: string, needle: string) => text.split("\n").findIndex((line) => line.includes(needle)) + 1;

/** Each task's calls, by task name, from the repository's files at the tasks' revisions. */
export function taskCalls(repo: string): Record<string, { calls: Call[]; done: string }> {
  const show = (revision: string, path: string) => git(repo, "show", `${revision}:${path}`);
  const units = show(REVISIONS["long-file"], "src/units.ts");
  // Each edit is one line: the worktree's line endings are the machine's (CRLF on Windows), and an edit's text
  // must match them. Each wrong line is the only one of its text in the file.
  const fix = (name: string, wrong: string, right: string): Call[] => {
    const at = lineOf(units, `export function ${name}(`);
    const line = `  return value * ${wrong};`;
    if (units.split(line).length !== 2) throw new Error(`"${line}" is not once in src/units.ts`);
    return [read("src/units.ts", at - 2, 8), edit("src/units.ts", line, `  return value * ${right};`)];
  };
  const report = show(REVISIONS.base, "src/report.ts");
  return {
    "1-noisy-tests": {
      calls: [
        shell("bun test"),
        read("src/text.ts"),
        edit("src/text.ts", '.replace(/^-+/g, "");', '.replace(/^-+|-+$/g, "");'),
        edit("src/text.ts", "return `${text.slice(0, max)}...`;", "return `${text.slice(0, Math.max(0, max - 3))}...`;"),
        edit("src/text.ts", 'return `${count} ${noun}${count > 1 ? "s" : ""}`;', 'return `${count} ${noun}${count === 1 ? "" : "s"}`;'),
        shell("bun test"),
      ],
      done: "Fixed slugify, truncate and plural in src/text.ts; every test passes.",
    },
    "2-repeated-reads": {
      calls: [
        shell("bun test tests/units.test.ts"),
        read("src/units.ts"),
        ...fix("inchesToCentimetres", "2.45", "2.54"),
        ...fix("poundsToKilograms", "0.54359237", "0.45359237"),
        ...fix("gallonsToLitres", "3.875411784", "3.785411784"),
        ...fix("acresToHectares", "4.0468564224", "0.40468564224"),
        read("src/units.ts"),
        shell("bun test"),
      ],
      done: "Fixed the four conversions in src/units.ts; every test passes.",
    },
    "3-edits": {
      calls: [
        { name: "grep", input: { pattern: "toFixed" } },
        read("src/money.ts"),
        read("src/invoice.ts"),
        edit("src/invoice.ts", 'import { lineCents, orderCents, type Order } from "./orders";', 'import { formatMoney } from "./money";\nimport { lineCents, orderCents, type Order } from "./orders";'),
        edit("src/invoice.ts", '${"$" + (lineCents(line) / 100).toFixed(2)}', "${formatMoney(lineCents(line))}"),
        edit("src/invoice.ts", '${"$" + (orderCents(order) / 100).toFixed(2)}', "${formatMoney(orderCents(order))}"),
        read("src/receipt.ts"),
        edit("src/receipt.ts", 'import { orderCents, type Order } from "./orders";', 'import { formatMoney } from "./money";\nimport { orderCents, type Order } from "./orders";'),
        edit("src/receipt.ts", 'const amount = "$" + (cents / 100).toFixed(2);', "const amount = formatMoney(cents);"),
        read("src/report.ts"),
        edit("src/report.ts", 'import { orderCents, type Order } from "./orders";', 'import { formatMoney } from "./money";\nimport { orderCents, type Order } from "./orders";'),
        edit("src/report.ts", 'const dollars = (cents: number) => "$" + (cents / 100).toFixed(2);', "const dollars = formatMoney;"),
        shell("bun run typecheck"),
        shell("bun test"),
      ],
      done: "Every amount now goes through formatMoney; typecheck and tests pass.",
    },
    "4-long-conversation": {
      calls: [
        read("README.md"),
        read("src/stats.ts"),
        shell("bun test"),
        // Each edit's old text is one line (see `fix`): new lines go in before it.
        edit(
          "src/stats.ts",
          "export function max(values: readonly number[]): number {",
          "export function median(values: readonly number[]): number {\n  if (values.length === 0) return 0;\n  const sorted = [...values].sort((a, b) => a - b);\n" +
            "  const mid = Math.floor(sorted.length / 2);\n  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;\n}\n\n" +
            "export function max(values: readonly number[]): number {",
        ),
        shell("bun test"),
        read("tests/stats.test.ts"),
        edit("tests/stats.test.ts", 'import { max, mean, min, sum } from "../src/stats";', 'import { max, mean, median, min, sum } from "../src/stats";'),
        edit(
          "tests/stats.test.ts",
          'test("each is 0 for no values", () => {',
          'test("median: the middle value, the mean of the two middle ones, 0 for none", () => {\n  expect(median([5, 1, 3])).toBe(3);\n  expect(median([4, 1, 3, 2])).toBe(2.5);\n  expect(median([])).toBe(0);\n});\n\n' +
            'test("each is 0 for no values", () => {',
        ),
        shell("bun test"),
        read("src/report.ts"),
        edit("src/report.ts", 'import { max, mean, min, sum } from "./stats";', 'import { max, mean, median, min, sum } from "./stats";'),
        edit(
          "src/report.ts",
          report.split("\n").find((line) => line.includes("Mean order"))!,
          `${report.split("\n").find((line) => line.includes("Mean order"))!}\n    \`Median order: \${dollars(Math.round(median(totals)))}\`,`,
        ),
        shell("bun test"),
        read("README.md"),
        edit("README.md", "- `src/stats.ts`: `sum`, `mean`, `min`, `max`.", "- `src/stats.ts`: `sum`, `mean`, `min`, `max`, `median`."),
        shell("bun run typecheck"),
        shell("bun test"),
      ],
      done: "Added median with its tests, its line in the sales report and its place in the README; typecheck and tests pass.",
    },
  };
}

/** The scripts for the whole suite, task by task in the suite's order. */
export function suiteScripts(repo: string, tasks: readonly string[], file = false): Script[] {
  const all = taskCalls(repo);
  return tasks.flatMap((task) => {
    const { calls, done } = all[task]!;
    return [
      ...calls.map((call, i): Script => ({ chunks: [], toolUse: { id: `${task.slice(0, 1)}_${i}`, ...(file && isFileOp(call.name) ? { name: "file", input: { op: call.name, ...call.input } } : call) }, usage: "measured" })),
      { chunks: [done], usage: "measured" },
    ];
  });
}

/** The suite copied into `root/suite`, its repository made beside its tasks. */
export function copySuite(root: string): string {
  const suite = join(root, "suite");
  mkdirSync(suite, { recursive: true });
  for (const task of ["1-noisy-tests", "2-repeated-reads", "3-edits", "4-long-conversation"]) cpSync(join(SUITE, task), join(suite, task), { recursive: true });
  makeRepo(join(suite, "repo"));
  return suite;
}

/** One run of the suite over the fake provider, with these settings put over every trial's. */
export async function fakeRun(fake: FakeProvider, suite: string, label: string, overrides: SettingOverrides = {}, runsDir?: string) {
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  const tasks = ["1-noisy-tests", "2-repeated-reads", "3-edits", "4-long-conversation"];
  fake.script(...suiteScripts(join(suite, "repo"), tasks, overrides["tools.interface"] === "file"));
  const result = await runEvaluation({
    suite,
    provider: "anthropic",
    model: TE_MODEL,
    label,
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
    ...(runsDir ? { runsDir } : {}),
    say: () => {},
    ask: async () => "n",
  });
  if (!result.ran) throw new Error(result.reason);
  return { run: result.run, path: result.path };
}

/**
 * `bun test/token-efficiency-fixture.ts <report.md>`: the report over the fake provider, the plumbing's proof
 * before any money is spent. A baseline and each change's run that is built and measurable here, in a temporary
 * Quartermaster home (deleted after), then `buildReport` with the replay estimates. Paths in it are of that home.
 */
if (import.meta.main) {
  const out = process.argv[2];
  if (!out) throw new Error("usage: bun test/token-efficiency-fixture.ts <report.md>");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { resolve } = await import("node:path");
  const { startFakeProvider } = await import("./fake-provider.ts");
  const { CHANGES, setWords } = await import("../src/eval/changes.ts");
  const { loadRun } = await import("../src/eval/compare.ts");
  const { buildReport } = await import("../src/eval/report.ts");
  const root = mkdtempSync(join(tmpdir(), "qm-te-report-"));
  process.env.QM_HOME = join(root, "home");
  process.env.QM_AGENTS_HOME = join(root, "agents");
  const fake = startFakeProvider();
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  try {
    const suite = copySuite(root);
    const base = await fakeRun(fake, suite, "baseline");
    console.error(`baseline: ${base.path}`);
    const runs = [];
    for (const change of CHANGES.filter((c) => !c.pending && !c.notMeasurable)) {
      const r = await fakeRun(fake, suite, change.id, change.set as SettingOverrides);
      console.error(`${change.id}: ${r.path}`);
      runs.push(loadRun(r.path));
    }
    const markdown = buildReport({
      baseline: loadRun(base.path),
      runs,
      estimate: true,
      suite: "evals/token-efficiency/tasks",
      model: "<provider>/<id>",
      linkFile: () => undefined,
      link: () => undefined,
      showPath: (path) => path.replace(root, "<temporary folder>"),
      preface: [
        "> **Every figure below is from the fake provider**, generated by `bun test/token-efficiency-fixture.ts .scratch/token-efficiency/report.md`: " +
          "a scripted model that does each task the same way in every run, its input tokens a quarter of each request's bytes, priced as claude-sonnet-4-5. " +
          "The runs were made in a temporary Quartermaster home, deleted after (`<temporary folder>`), so their ids and paths are not on any machine. " +
          "They show that the four tasks end verified on their checks, that every change's run is found by its settings, that the replay estimates verify, " +
          "and how the rule reads the result. They say nothing about what a real model would do with each change.",
        ">",
        "> **The developer's next step: the live runs, on one real model and one revision.** From Quartermaster's folder (each run prints an estimate and asks before spending):",
        ">",
        "> ```",
        ...[
          "bun evals/token-efficiency/tasks/make-repo.ts",
          ...["baseline", ...CHANGES.filter((c) => !c.pending && !c.notMeasurable).map((c) => c.id)].map((id) => {
            const change = CHANGES.find((c) => c.id === id);
            return `qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label ${id}${change ? ` ${setWords(change)}` : ""}`;
          }),
          ["qm eval report <baseline run>", ...CHANGES.filter(c => !c.pending && !c.notMeasurable).map(c => "<" + c.id + " run>"), "--estimate --out .scratch/token-efficiency/report.md"].join(" "),
        ].map((line) => `> ${line}`),
        "> ```",
      ],
    });
    writeFileSync(resolve(out), markdown.split(root).join("<temporary folder>"), "utf8");
    console.error(`written ${resolve(out)}`);
  } finally {
    fake.release();
    await fake.stop();
    await Bun.sleep(200);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
