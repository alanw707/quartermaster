import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startFakeProvider, type Script } from "../../test/fake-provider.ts";
import type { RunFile } from "../../src/eval/run.ts";

// Launch once per checkout. Keep the suite, fake provider and replies fixed.
const checkout = resolve(process.argv[2] ?? ".");
const moduleAt = (file: string) => pathToFileURL(join(checkout, "src", file)).href;
const repo = join(import.meta.dir, "../token-efficiency/tasks/project/base");
const source = (path: string) => readFileSync(join(repo, path), "utf8").replaceAll("\r\n", "\n");
const replies: Script[] = [];
function call(name: string, input: Record<string, string>) {
  replies.push({ chunks: [], toolUse: { id: `call_${replies.length}`, name, input }, usage: "measured" });
}
function change(path: string, transform: (s: string) => string) {
  call("read", { path });
  call("write", { path, content: transform(source(path)) });
}
const done = () => replies.push({ chunks: ["Done."], usage: "measured" });
change("src/text.ts", (s) => s.replace("  return `${text.slice", '  if (max < 3) return ".".repeat(Math.max(0, max));\n  return `${text.slice'));
done();
for (const file of ["invoice", "receipt", "report"]) {
  change(`src/${file}.ts`, (s) => 'import { formatMoney } from "./money";\n' +
    s.replace(/"\$" \+ \((.*?) \/ 100\)\.toFixed\(2\)/g, "formatMoney($1)"));
}
done();
change("package.json", (s) => s.replace('"private":', '"version": "0.1.0",\n  "private":'));
call("write", { path: "CHANGELOG.md", content: "## 0.1.0\n\nInitial release with formatMoney.\n" });
change("README.md", (s) => s + "\nVersion: 0.1.0\n");
done();

const root = mkdtempSync(join(tmpdir(), "qm-prompt-"));
const fake = startFakeProvider();
try {
  process.env.QM_HOME = join(root, "home");
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  const { setCredential } = await import(moduleAt("credentials.ts"));
  const { runEvaluation }: typeof import("../../src/eval/run.ts") = await import(moduleAt("eval/run.ts"));
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  fake.script(...replies);
  const result = await runEvaluation({
    suite: import.meta.dir, provider: "anthropic", model: "claude-sonnet-4-5",
    say: () => {}, ask: async () => "n",
  });
  if (!result.ran) throw Error("Expected a local evaluation");
  const run: RunFile = JSON.parse(readFileSync(result.path, "utf8"));
  console.log("Fixed replies, no cache. Input estimate: ceil(request bytes / 4) per call.");
  for (const t of run.trials) {
    const acceptance = t.checks?.find((c) => c.name === "task");
    console.log(t.task, t.outcome, t.requests, "requests, estimated input", t.tokens.input, t.why);
    if (t.outcome !== "completed" || acceptance?.baseline !== "fail" || acceptance.outcome !== "pass") {
      console.error(t.checks);
      process.exitCode = 1;
    }
  }
  if (fake.requests.length !== replies.length) throw Error("Unexpected request count");
} finally {
  fake.release();
  await fake.stop();
  rmSync(root, { recursive: true, force: true });
}
