/** Local, deterministic coding projects for paired eval runs. No provider calls. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = mkdtempSync(join(tmpdir(), "qm-cache-"));
const tasks = [
  {
    name: "orders",
    spec: "Return an object of net cents per customer. Ignore void orders. Trim and lowercase customer IDs. Only the first non-void record per order ID counts. Subtract refundCents once per order after multiplying unitCents by quantity. Keep zero and negative totals.",
    rows: (i: number) => ({ id: "ord-" + Math.floor(i/2), customer: [" Eve ", "EVE", "Kai", "KAI ", "Ann"][i%5], status: i%7 ? "paid" : "void", unitCents: (i*71)%151, quantity: i%4+1, refundCents: i%5 ? 7 : 240 }),
    filter: 'return rows.filter(row => row.status !== "cancelled");',
    key: "return row.customer.trim();",
    value: "return (row.unitCents - row.refundCents) * row.quantity;",
    oracle: `const seen = new Set(); const result = {};
      for (const row of rows) {
        if (row.status === "void" || seen.has(row.id)) continue;
        seen.add(row.id);
        const id = row.customer.trim().toLowerCase();
        result[id] = (result[id] ?? 0) + row.quantity * row.unitCents - row.refundCents;
      } return result;`,
  },
  {
    name: "telemetry",
    spec: "Return the peak integer latency in milliseconds for each service in UTC on 2026-03-08 only (start inclusive, next midnight exclusive). Ignore maintenance events. Trim and lowercase service IDs. Input durations are microseconds. Round positive fractional milliseconds up and preserve zero. Do not include services without eligible samples.",
    rows: (i: number) => ({ service: [" API ", "api", "sales", "Jobs", "jobs "][i%5], at: ["2026-03-08T00:00:00Z","2026-03-08T23:00:00-02:00","2026-03-09T00:00:00Z","2026-03-07T19:30:00-05:00","2026-03-08T16:22:19Z"][i%5], maintenance: i%7===3, durationUs: (i*4397)%32007 }),
    filter: 'return rows.filter(row => row.at.startsWith("2026-03-08"));',
    key: "return row.service;",
    value: "return Math.floor(row.durationUs / 1000);",
    oracle: `const result = {};
      for (const row of rows) {
        if (row.maintenance || new Date(row.at).toISOString().slice(0,10) !== "2026-03-08") continue;
        const id = row.service.trim().toLowerCase();
        result[id] = Math.max(result[id] ?? 0, Math.ceil(row.durationUs/1000));
      } return result;`,
  },
  {
    name: "stock",
    spec: "Return available stock by SKU across warehouses. Normalize SKU and warehouse IDs by trimming and uppercasing. Keep only the highest revision per normalized SKU and warehouse pair (last record wins ties). If that record is deleted ignore the pair entirely, otherwise add max(0, onHand - reserved) for that pair. Keep active zero totals. Warehouse and SKU identifiers can contain punctuation.",
    rows: (i: number) => ({ sku: ["t-4", " T-4 ", "x:7","X:7","X"][i%5], warehouse: ["W"," w ", "A", "a", "7:A"][i%5], revision: i%4, deleted: i%7===2, onHand: i%12, reserved: i%6+1 }),
    filter: "return rows.filter(row => !row.deleted);",
    key: "return row.sku;",
    value: "return row.onHand - row.reserved;",
    oracle: `const last = new Map(), result = {};
      for (const row of rows) {
        const id = JSON.stringify([row.sku, row.warehouse].map(x=>x.trim().toUpperCase()));
        if (!last.has(id) || last.get(id).revision <= row.revision) last.set(id,row);
      }
      for (const row of last.values()) {
        if(row.deleted) continue;
        const sku = row.sku.trim().toUpperCase();
        result[sku] = (result[sku] ?? 0) + Math.max(0,row.onHand-row.reserved);
      } return result;`,
  },
];

for (const task of tasks) {
  const dir = join(root,task.name), cwd = join(dir,"project");
  mkdirSync(join(cwd,"src"), {recursive:true});
  const put = (name:string, text:string) => writeFileSync(join(cwd,name),text+"\n");
  const git = (...args:string[]) => execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
  const sample = Array.from({length:64},(_,i)=>task.rows(i));
  const fields = Object.entries(sample[0]!).map(([key,v])=>key+": "+typeof v).join("; ");
  put("src/model.ts", "export type Row = { "+fields+" };");
  for (const [name,parameter,body] of [["filter","rows: Row[]",task.filter],["key","row: Row",task.key],["value","row: Row",task.value]] as const) {
    put("src/"+name+".ts", 'import type { Row } from "./model";\nexport function '+name+"("+parameter+") {\n  "+body+"\n}");
  }
  put("src/report.ts", `import type { Row } from "./model";
import { filter } from "./filter";
import { key } from "./key";
import { value } from "./value";
export function report(rows:Row[]):Record<string,number> {
  const totals: Record<string,number> = {};
  for(const row of filter(rows)) {
    totals[key(row)] = (totals[key(row)] ?? 0) + value(row);
  }
  return totals;
}`);
  put("sample.json",JSON.stringify(sample));
  put("reproduce.ts",`import rows from "./sample.json";
console.log(JSON.stringify(rows, null, 2));`);
  put("smoke.test.ts",`import { test, expect } from "bun:test";
import { report } from "./src/report";
test("empty dataset", () => expect(report([])).toEqual({}));`);
  const prompt = "Fix the reporting defect in this TypeScript project. First run bun reproduce.ts to inspect the production-style input and inspect the existing implementation. "+task.spec+" Preserve the report(rows) API, avoid input mutation and keep the modules typed. Add regression tests for the boundary cases and run bun test. Only change src and add test files. Summarize the fix and verification.";
  git("init","-q"); git("add","."); git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-qm","Initial report");
  const check = join(dir,"check.ts");
  writeFileSync(check,`import { deepStrictEqual } from "node:assert";
const { report } = require(process.cwd()+"/src/report.ts");
function reference(rows) { ${task.oracle} }
const pool = ${JSON.stringify(Array.from({length:133},(_,i)=>task.rows(i+13)))};
for(let n=0;n<100;n++){
 const rows = Array.from({length:n%33},(_,j)=>pool[(n*17+j*3)%pool.length]);
 const old = structuredClone(rows);
 deepStrictEqual(report(rows), reference(old));
 deepStrictEqual(rows,old);
}`);
  writeFileSync(join(dir,"task.json"),JSON.stringify({repo:"project",revision:git("rev-parse","HEAD"),prompt,
    checks:[{name:"oracle",command:'bun "' + check + '"'},{name:"tests",command:"bun test"}],timeoutMinutes:6},null,2));
}
console.log(root);
