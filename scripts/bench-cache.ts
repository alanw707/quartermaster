/** Read-only verification for the three disposable cache-fixtures projects.
 * bun scripts/bench-cache.ts <directory of six evaluation runs>
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import type { RunFile } from "../src/eval/run.ts";
import { readEvents } from "../src/record.ts";
import { rebuildRequest, requestEvents } from "../src/requests.ts";
import { reportedUsageByRequest } from "../src/inspect.ts";

const dir = Bun.argv[2];
if (!dir) throw Error("Give the directory of six completed runs");
const expected = new Set(["orders","stock","telemetry"].flatMap(task => [task+"-base",task+"-auto"]));
const identity = new Map<string,string>();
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
  assert.deepEqual(trial.accounting.models, ["codex/gpt-6.3-astra"]);
  const events = readEvents(trial.record);
  const start = events[0]!;
  assert.equal(start.contextPolicy, "maximum");
  assert.equal((start.previewRules as string[]).includes("evidence"),candidate);
  const visible = (start.tools as {name:string}[]).some(t=>t.name==="result_search");
  assert.equal(visible || ((start.lookup ?? []) as string[]).includes("result_search"), candidate);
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
    assert(body.model === "gpt-6.3-astra" && body.reasoning?.effort === "low");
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
  rows.push({label:run.label,verified:trial.verified,requests:requests.length,firstHit,total:input+cached,
    input,cached,output,notionalUSD:trial.cost[0].amount,seconds:trial.durationMs/1000});
}
assert(!expected.size,"Missing pairs");
console.table(rows.sort((a,b)=>a.label.localeCompare(b.label)));
