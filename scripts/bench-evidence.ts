/** Read-only. Explicit record paths only. Never print content, paths or session IDs.
 * bun scripts/bench-evidence.ts [--limit=N] <record.jsonl> ...
 */
import { createReadStream, readFileSync } from "node:fs";
import { FileOutputStore, sha256Of } from "../src/context/output-store.ts";
import { searchEvidence } from "../src/context/evidence-search.ts";
import { choose, textOf, type PreviewInput } from "../src/context/preview.ts";
import { compactSearch, catalogueText, BUILTIN_SOURCE } from "../src/lookup.ts";
import { describeTools, toolDefinitions } from "../src/tools/index.ts";
import { resultSearchTool } from "../src/tools/result-search.ts";
import type { SessionEvent } from "../src/record.ts";
import { DEFAULT_TOOL_OUTPUT_CAP } from "../src/tools/cap.ts";
import { localCount } from "../src/inspect.ts";

// Skip large request bodies and wire blocks. Keep only material needed to
// reproduce the original masking schedule and the inputs to each preview.
async function eventsOf(file: string, limit: number) {
  const events: SessionEvent[] = [];
  let pending = "", requests = 0;
  for await (const chunk of createReadStream(file, { encoding: "utf8", highWaterMark: 1024 * 1024 })) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!;
    for (const line of lines) {
      if (!line) continue;
      const header = line.slice(0, 200);
      if (/"type":"block"/.test(header)) continue;
      if (/"type":"request"/.test(header)) {
        const head = header.match(/"seq":(\d+).*?"index":(\d+)/);
        if (!head) throw Error("Unknown request header");
        events.push({ type: "request", seq: Number(head[1]), index: Number(head[2]), time: "" });
        if (++requests === limit) return events;
      } else events.push(JSON.parse(line));
    }
  }
  if (pending.trim()) throw Error("Incomplete record");
  return events;
}

const baseline = ["slice", "bun-test", "tsc", "git-status", "install", "collapse", "shell-preview", "adaptive", "outline", "preview"];
const proposed = ["slice", "evidence", ...baseline.slice(1)];
const round = (n: number) => Math.round(n * 1000) / 1000;
const tokens = (text: string) => localCount(text, "bench:" + sha256Of(text));
async function run(file: string, limit: number) {
  if (!file.endsWith(".jsonl")) throw Error("Expected session record");
  const events = await eventsOf(file, limit);
  const dir = file.slice(0,-6) + ".outputs";
  const store = new FileOutputStore(dir);
  const args = new Map<string, unknown>();
  const unsent = new Set(events.filter(e=>e.type==="request_failed" && e.sent===false).map(e=>e.request));
  let incrementalTokens = 0, requests = 0, withoutOriginal = 0;
  const active = new Map<string, number>();
  const allowed = new Set<string>();
  const samples: PreviewInput[] = [];
  let changed = 0, lostDiagnostics = 0, changedFailures = 0, missing = 0, calls = 0;
  const queries = ["error", "failed", "warning", "timeout", "exit code", "test"];
  const present = new Set<string>();
  const start = events[0]!;
  for (const e of events) {
    if (e.type === "history_summarised") throw Error("Use a record without history summaries");
    if (e.type === "context_masked" && Array.isArray(e.toolCallIds))
      for (const id of e.toolCallIds) active.delete(String(id));
    if (e.type === "request" && !unsent.has(e.index)) {
      requests++;
      for (const delta of active.values()) incrementalTokens += delta;
    }
    if (e.type === "tool_call") args.set(String(e.toolCallId), e.arguments);
    if (e.type !== "tool_result") continue;
    calls++;
    const m = e.message as any;
    const stored = m.details?.shown;
    if (!stored) { withoutOriginal++; continue; }
    const full = store.get(stored.sha256);
    if (full === undefined || sha256Of(full) !== stored.sha256) { missing++; continue; }
    allowed.add(stored.sha256);
    for (const q of queries) if (full.toLowerCase().includes(q)) present.add(q);
    const input: PreviewInput = { content: [{ type: "text", text: full }, ...m.content.filter((c: any) => c.type !== "text")],
      toolName: m.toolName, args: args.get(m.toolCallId), cap: Number(start.toolOutputCap ?? DEFAULT_TOOL_OUTPUT_CAP),
      isError: !!m.isError, details: m.details, stored };
    samples.push(input);
    const a = choose(input, baseline), b = choose(input, proposed);

    const old = textOf(a.content), next = textOf(b.content);
    if (old === next) continue;
    active.set(m.toolCallId, tokens(old) - tokens(next));
    changed++;
    if (input.isError) changedFailures++;
    for (const line of old.split("\n")) {
      if (/\(fail\)|^error\b|^warning\b|^fatal\b|^exit code: [^0]|^### (Open questions|Checks)/i.test(line) && !next.includes(line)) lostDiagnostics++;
    }
  }
  const search = resultSearchTool({cwd:"."},()=>store);
  const description = readFileSync(new URL("../prompts/tools/result_search.md", import.meta.url),"utf8").trim();
  const tools = describeTools([search],()=>description);
  const residentSchema = tokens(JSON.stringify(toolDefinitions(tools)[0])) * requests;
  const compactSchema = tokens(JSON.stringify(toolDefinitions(tools.map(compactSearch))[0])) * requests;
  const catalogue = (names:string[]) => catalogueText(names.map(name=>({source:BUILTIN_SOURCE,tool:{name}})));
  const sharedCatalogue = (tokens(catalogue(["ls",search.name])) - tokens(catalogue(["ls"]))) * requests;
  const timings = [[],[]] as [number[],number[]];
  for (let rep = 0; rep < 9; rep++) for (const rules of rep % 2 ? [baseline,proposed] : [proposed,baseline]) {
    const t = performance.now();
    for (const input of samples) choose(input,rules);
    if (rep) timings[rules === baseline ? 0 : 1].push(performance.now()-t);
  }
  const batches = [];
  for (let i=0;i<3;i++) {
    const t = performance.now();
    const result = await searchEvidence(store,queries,4800,undefined,allowed);
    const latency = performance.now()-t;
    const hits = result.text.split("\n").filter(l => /^Q\d+ [a-f0-9]{12,64}:/.test(l));
    let mismatches = 0;
    const found = new Set<string>();
    for (const line of hits) {
      const [,n,hash,num] = /^Q(\d+) ([a-f0-9]{12,64}):(\d+)/.exec(line)!;
      const source = store.get([...allowed].find(h=>h.startsWith(hash!))!)?.split("\n")[Number(num)-1]?.toLowerCase();
      const query = queries[Number(n)-1]!;
      if (!source || !query.split(" ").every(w => source.includes(w))) mismatches++;
      else found.add(query);
    }
    batches.push({ ms: round(latency), hits: hits.length, mismatches, skipped: result.skipped,
      found: found.size, present: present.size, replyTokens: localCount(result.text,sha256Of(result.text)) });
  }
  console.log(JSON.stringify({ requests,calls,missing,withoutOriginal,changed,changedFailures,lostDiagnostics,
    incrementalTokens,residentSchema,compactSchema,sharedCatalogue,
    medianPreviewMs: timings.map(v => round(v.sort((a,b)=>a-b)[4]!)), batches }));
}
const args = Bun.argv.slice(2);
const limit = Number(args.find(a=>a.startsWith("--limit="))?.slice(8) ?? Infinity);
for (const file of args.filter(a=>!a.startsWith("--"))) await run(file,limit);
