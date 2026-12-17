/** Read-only verification for the three disposable cache-fixtures projects.
 * bun scripts/bench-cache.ts [--without-search] <six-run directory> [more rounds for the same model...]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import type { RunFile } from "../src/eval/run.ts";
import { readEvents } from "../src/record.ts";
import { rebuildRequest, requestEvents } from "../src/requests.ts";
import { reportedUsageByRequest } from "../src/inspect.ts";

const args = Bun.argv.slice(2);
const withSearch = args[0] !== "--without-search";
const directories = withSearch ? args : args.slice(1);
if (!directories.length) throw Error("Give one directory of six completed runs per round");
const tasks = ["orders","stock","telemetry"];
const identity = new Map<string,string>();
const records = new Set<string>();
let model: string | undefined;
let toolInterface: string | undefined;

function verifyRound(dir: string, round: number) {
  const expected = new Set(tasks.flatMap(task => [task+"-base",task+"-auto"]));
  const rows = [];
  for (const folder of readdirSync(dir, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const run: RunFile = JSON.parse(readFileSync(join(dir,folder.name,"run.json"),"utf8"));
    const trial = run.trials[0];
    assert(run.endedAt && run.trials.length === 1 && trial?.record, "Incomplete run");
    assert(run.label && expected.delete(run.label), "Unknown or repeated arm");
    const candidate = run.label.endsWith("-auto");
    assert.equal(run.label, trial.task + (candidate ? "-auto" : "-base"));
    assert(trial.accounting?.complete && trial.accounting.workers === 0);
    model ??= run.model;
    assert(run.provider === "codex" && run.model === model, "Compare one Codex model at a time");
    assert.deepEqual(trial.accounting.models, ["codex/" + model]);
    const events = readEvents(trial.record);
    const start = events[0]!;
    assert(typeof start.sessionId === "string" && !records.has(start.sessionId), "Missing or repeated session");
    records.add(start.sessionId);
    assert.equal(start.model, model);
    assert.equal(start.contextPolicy, "maximum");
    const mode = (start.settings as {tools?: {interface?: string}} | undefined)?.tools?.interface;
    assert(mode, "Missing recorded tool interface");
    toolInterface ??= mode;
    assert.equal(mode, toolInterface, "Unmatched tool interfaces");
    assert.equal((start.previewRules as string[]).includes("evidence"),candidate);
    const visible = (start.tools as {name:string}[]).some(t=>t.name==="result_search");
    assert.equal(visible || ((start.lookup ?? []) as string[]).includes("result_search"), candidate && withSearch, "Unexpected result_search placement");
    const prompt = events.find(e=>e.type==="user_message")?.message as {content?:unknown} | undefined;
    assert(prompt?.content, "Missing task prompt");
    const key = JSON.stringify([trial.taskHash,trial.accounting.revision,prompt.content]);
    if (identity.has(trial.task)) assert(identity.get(trial.task) === key, "Unmatched tasks");
    identity.set(trial.task,key);
    const usage = reportedUsageByRequest(events);
    let input=0, cached=0, output=0, firstHit=0, prefix: string | undefined;
    const requests = requestEvents(events);
    assert.equal(requests.length,trial.requests);
    for (const [i,event] of requests.entries()) {
      const rebuilt = rebuildRequest(events, Number(event.index));
      assert(rebuilt.ok, "Request could not be verified");
      const body = JSON.parse(new TextDecoder().decode(rebuilt.bytes));
      assert(body.model === model && body.reasoning?.effort === "low");
      const fixed = JSON.stringify([body.instructions,body.tools]);
      if (i) assert(fixed === prefix, "System or tool prefix changed during a trial");
      prefix = fixed;
      const tokens = usage.get(event.seq);
      assert(tokens, "Missing provider usage");
      input += tokens.input;
      cached += tokens.cached;
      output += tokens.output;
      if (!firstHit && tokens.cached) firstHit = i+1;
    }
    assert.deepEqual([input,cached,output],[trial.tokens.input,trial.tokens.cacheRead,trial.tokens.output]);
    assert(trial.cost.length === 1 && trial.cost[0]?.notional && trial.cost[0].unit==="USD" && !trial.unpriced.length);
    const refused = events.filter(e => {
      if (e.type !== "tool_result") return false;
      const result = e.message as { toolName: string; isError?: boolean; content?: { text?: string }[] };
      if (result.toolName !== "write" && result.toolName !== "edit") return false;
      return result.isError && /changed since you last read it|^No file snapshot\.|^File changed since the last snapshot\./.test(result.content?.[0]?.text ?? "");
    }).length;
    const repeats = events.filter(e => e.type === "context_masked" && e.rule === "repeat")
      .reduce((n,e) => n + (e.toolCallIds as string[]).length, 0);
    rows.push({round,refused,repeats,label:run.label,verified:trial.verified,requests:requests.length,firstHit,total:input+cached,
      input,cached,output,notionalUSD:trial.cost[0].amount,seconds:trial.durationMs/1000});
  }
  assert(!expected.size,"Missing pairs");
  return rows.sort((a,b)=>a.label.localeCompare(b.label));
}

const rounds = directories.map((dir, index) => verifyRound(dir,index+1));
const pairs = rounds.flatMap(rows => tasks.map(task => {
  const base = rows.find(row => row.label === task+"-base")!;
  const candidate = rows.find(row => row.label === task+"-auto")!;
  const inputSaved = base.total - candidate.total;
  const costSaved = base.notionalUSD - candidate.notionalUSD;
  return { round: base.round, task, baselineVerified: base.verified, candidateVerified: candidate.verified,
    inputSaved, estimatedUSDSaved: +costSaved.toFixed(8),
    passed: base.verified && candidate.verified && inputSaved > 0 && costSaved > 1e-10 };
}));
console.log(model, toolInterface, withSearch ? "candidate search enabled" : "search disabled in both arms");
console.table(rounds.flat());
console.table(pairs);
console.log(pairs.filter(pair => pair.passed).length + "/" + pairs.length +
  " pairs verified both repairs and reduced total input and estimated cost.");
