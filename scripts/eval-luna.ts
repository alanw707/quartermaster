// #285: compare the two real worker prompts on synthetic, read-only tasks. No model call without --run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { win32 } from "node:path";
import type { Context } from "@mariozechner/pi-ai";
import { sandbox } from "../test/harness.ts";
import { loadAgents } from "../src/agents/profiles.ts";
import { codexBaseUrl } from "../src/codex.ts";
import { loadExtensions } from "../src/extensions.ts";
import { connect, type Connection } from "../src/gateway.ts";
import { fillPlaceholders } from "../src/prompts.ts";
import { newSessionId, readEvents } from "../src/record.ts";
import { Session } from "../src/runner.ts";
import { loadSettings } from "../src/settings.ts";
import { linesOf } from "../src/tools/read.ts";
import { globMatcher } from "../src/tools/walk.ts";
import { accessText } from "../src/workers/jobs.ts";

const model = "gpt-6-luna";
const cwd = "C:/fixture";
const cases = [
  ["flow.js", 'export function route(x){return x.active ? "blue" : "amber";}\nexport const run=()=>route({active:false});', "What does run() return?", "amber"],
  ["limit.js", 'export const cap=14;\nexport function remaining(n){return Math.max(0,cap-n*2)}', "What does remaining(4) return?", "6"],
  ["owner.js", 'const owners={alpha:"core",beta:"ops",gamma:"design"};\nexport const owner=key=>owners[key]??"unknown";', 'What does owner("beta") return?', "ops"],
] as const;

// Only return in-memory fixture text. Never execute the model's tool or open its path.
export function matchesFile(requested: unknown, expected: string): boolean {
  return typeof requested === "string" && !requested.includes("\0") &&
    win32.resolve(cwd, requested).toLowerCase() === win32.resolve(cwd, expected).toLowerCase();
}

// A separate answer field lets the specialist cite evidence without guessing which number is the result.
export function matchesAnswer(reply: string, expected: string): boolean {
  const fields = reply.trim().split(/\r?\n/).filter(line => /^\s*answer\s*:/i.test(line));
  if (fields.length > 1) return false;
  const value = (fields[0] ?? reply).trim().replace(/^answer\s*:\s*/i, "").replace(/\.$/, "");
  return value === expected || ["`", "'", '"'].some(q => value === q + expected + q);
}

// Only log known tool names, never arguments or arbitrary model text.
export function callFailure(names: readonly string[]): string | undefined {
  if (!names.length) return "missing read";
  if (names.length === 1 && names[0] === "read") return;
  const safe = names.map(name => ["read", "ls", "grep", "find", "shell", "write", "edit", "tasks", "job", "web_search"].includes(name) ? name : "unknown");
  return (names.length === 1 ? "wrong tool: " : "multiple calls: ") + safe.join(",");
}

// Discovery can only see the single synthetic file, never the host filesystem.
export function discovery(step: number, calls: readonly { name: string; arguments: Record<string, unknown> }[], file: string, source: string): string | undefined {
  const call = calls[0];
  if (step !== 0 || calls.length !== 1 || !call) return;
  const { path = ".", pattern } = call.arguments;
  if (!matchesFile(path, ".")) return;
  if (call.name === "ls") return `${file}  ${Buffer.byteLength(source)} bytes`;
  if (call.name === "find" && typeof pattern === "string" && pattern.trim()) {
    return globMatcher(pattern)(file) ? file : "No paths match in .";
  }
}

type Totals = { trials: number; passed: number; tokens: number; estimatedUSD: number };

export function passesGate(plain: Totals, explorer: Totals): boolean {
  const target = cases.length * 3;
  return plain.trials === target && explorer.trials === target && plain.passed > 0 &&
    explorer.passed >= plain.passed && explorer.tokens < plain.tokens && explorer.estimatedUSD < plain.estimatedUSD;
}

async function templates(connection: Connection) {
  const box = sandbox();
  const env = ["QM_HOME", "QM_COPILOT_HOME", "QM_PI_HOME", "QM_AGENTS_HOME", "QM_CLAUDE_HOME"].map(key => [key, process.env[key]] as const);
  const workers: Omit<Context, "messages">[] = [];
  let overhead = 0;
  try {
    for (const [key] of env) process.env[key] = box.home;
    const explorer = loadAgents(box.work).agents.find(a => a.name === "explorer");
    assert(explorer);
    for (const i of [0, 1, 2, 3]) {
      const settings = loadSettings(box.work);
      settings.settings.agents.enabled = i % 2 === 1;
      const extensions = await loadExtensions({ cwd: box.work, settings, model, sessionId: newSessionId() });
      const session = new Session({ connection, cwd: box.work, settings, extensions, thinking: "low", onEvent: () => {},
        startedFrom: i < 2 ? { kind: "brief", chief: "benchmark", toolCallId: "trial", job: 1, access: "read", text: "test", prompt: { name: "WORKER.md", source: "builtin", hash: "test" } } : undefined,
        agent: i === 1 ? explorer : undefined });
      session.end("user_exit");
      const start = readEvents(session.record.path)[0]!;
      assert.equal(start.type, "session_start");
      assert(Array.isArray(start.skills) && !start.skills.length);
      assert(!start.projectFiles || (Array.isArray(start.projectFiles) && !start.projectFiles.length));
      if (i >= 2) {
        overhead += (i === 3 ? 1 : -1) * JSON.stringify(start.tools).length;
        continue;
      }
      let clean = JSON.stringify({ systemPrompt: start.systemPrompt, tools: start.tools });
      for (const folder of [box.work, box.home, process.env.USERPROFILE]) {
        if (folder) clean = clean.replaceAll(JSON.stringify(folder).slice(1, -1), folder === box.work ? cwd : "C:/sandbox");
      }
      assert(!process.env.USERNAME || !clean.toLowerCase().includes(process.env.USERNAME.toLowerCase()));
      workers.push(JSON.parse(clean));
    }
    return { workers, overhead };
  } finally {
    for (const [key, value] of env) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    box.cleanup();
  }
}

async function run() {
  assert.equal(codexBaseUrl(), "https://chatgpt.com/backend-api");
  const connection = await connect("codex", model);
  assert.equal(connection.model.id, model);
  const { workers, overhead } = await templates(connection);
  const framing = readFileSync(new URL("../prompts/WORKER.md", import.meta.url), "utf8");
  const rates = JSON.parse(readFileSync(new URL("../prices/codex.json", import.meta.url), "utf8")).models[model];
  const price = (input: number, output: number, cached = 0) => (input * rates.input + output * rates.output + cached * rates.cacheRead) / 1e6;
  const totals = workers.map(() => ({ trials: 0, passed: 0, directRead: 0, strictPassed: 0, discoveries: 0, discoveryTokens: 0, discoveryUSD: 0, tokens: 0, estimatedUSD: 0, ms: 0 }));
  console.log({ model, overheadCharsPerChiefRequest: overhead, tools: workers.map(w => w.tools?.length) });
  for (let repeat = 0; repeat < 3; repeat++) for (const [index, [file, source, question, answer]] of cases.entries()) {
    for (const arm of (index + repeat) % 2 ? [1, 0] : [0, 1]) {
      const brief = `Use read once on ${file}. ${question} Give a line exactly in the form Answer: <value> without quotes. Put any file or line citations on a separate line.`;
      const text = fillPlaceholders(framing, { access: accessText("read"), brief });
      const context: Context = { ...workers[arm], messages: [{ role: "user", content: text, timestamp: Date.now() }] };
      const start = Date.now();
      const row = totals[arm]!;
      let discovered = false;
      let result = "missing read", path = "none", tokens = 0, cost = 0;
      for (let step = 0; step < 3; step++) {
        const spent = totals.reduce((sum, row) => sum + row.estimatedUSD, cost);
        assert(spent + price(rates.contextLimit, 500) < 0.10, "estimated cost ceiling");
        const stream = await connection.stream(connection.model, context, { reasoning: "low", maxTokens: 500, signal: AbortSignal.timeout(45000) });
        const reply = await stream.result();
        assert(reply.stopReason !== "error" && reply.stopReason !== "aborted", "provider error; stop without fallback");
        const u = reply.usage;
        tokens += u.input + u.cacheRead + u.cacheWrite + u.output;
        cost += price(u.input + u.cacheWrite, u.output, u.cacheRead);
        const calls = reply.content.filter(c => c.type === "toolCall");
        if (path !== "none") {
          const response = reply.content.filter(c => c.type === "text").map(c => c.text).join("");
          result = calls.length ? "extra call" : matchesAnswer(response, answer) ? "pass" : "wrong answer or format";
          break;
        }
        const listing = discovery(step, calls, file, source);
        if (listing !== undefined) {
          const call = calls[0]!;
          discovered = true;
          row.discoveries++;
          row.discoveryTokens += tokens;
          row.discoveryUSD += cost;
          context.messages.push(reply, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: listing }], timestamp: Date.now(), isError: false });
          continue;
        }
        const problem = callFailure(calls.map(call => call.name));
        if (problem) { result = problem; break; }
        const call = calls[0]!;
        const { path: requested, offset, limit } = call.arguments;
        if (!matchesFile(requested, file)) { result = "wrong path"; break; }
        path = requested === file ? "literal" : "equivalent";
        if ([offset, limit].some(n => n !== undefined && (!Number.isSafeInteger(n) || Number(n) < 1))) { result = "bad range"; break; }
        if (!discovered) row.directRead++;
        const output = offset || limit ? linesOf(source, Number(offset) || undefined, Number(limit) || undefined) : source;
        context.messages.push(reply, { role: "toolResult", toolCallId: call.id, toolName: "read", content: [{ type: "text", text: output }], timestamp: Date.now(), isError: false });
      }
      row.trials++;
      row.strictPassed += Number(!discovered && result === "pass");
      row.passed += Number(result === "pass");
      row.tokens += tokens;
      row.estimatedUSD += cost;
      row.ms += Date.now() - start;
      console.log(repeat + 1, file, arm ? "explorer" : "plain", result, path, discovered ? "discovery" : "no discovery", tokens, cost.toFixed(7));
    }
  }
  const passed = passesGate(totals[0]!, totals[1]!);
  console.log(JSON.stringify({ plain: totals[0], explorer: totals[1], passed }));
  if (!passed) process.exitCode = 1;
}

if (import.meta.main && Bun.argv.slice(2).join(" ") === "--run") await run();
