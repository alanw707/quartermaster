/** Create six deterministic, disposable projects. No live calls. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const root = mkdtempSync(join(tmpdir(),"qm-lookup-"));
const cases = [
  ["single", "Find the release ID in the Aurora release line.", "AZ7746", "Aurora release AZ7746", true],
  ["batch", "Find the Atlas port and Lyra port, in that order, comma-separated with no spaces.", "3146,8895", "Atlas port 3146|Lyra port 8895", true],
  ["diagnostic", "Find the final status of the Birch build, ignoring earlier attempts.", "REJECTED", "Birch attempt OK|Birch final REJECTED", true],
  ["json", "Read inventory.json and sum only those quantities where active is true.", "42", "", false],
  ["code", "Fix sum in math.ts so it adds its two arguments. Do not create answer.txt.", "", "", false],
  ["small", "Read settings.txt and extract the lowercase region name.", "west", "", false],
] as const;
for (const [name,goal,answer,entries,search] of cases) {
  const dir = join(root,name), cwd = join(dir,"project");
  mkdirSync(cwd,{recursive:true});
  const put = (file:string, text:string) => writeFileSync(join(cwd,file),text);
  const git = (...args:string[]) => execFileSync("git",args,{cwd,encoding:"utf8"}).trim();
  git("init","-q");
  if (search) {
    const lines = Array.from({length:1800},(_,i)=>"service healthy on node " + i);
    entries.split("|").forEach((line,n)=>lines[720+n*240]=line);
    put("log.ts","console.log("+JSON.stringify(lines.join("\n"))+");\n");
  } else if (name==="json") put("inventory.json", JSON.stringify([{active:true,quantity:19},{active:false,quantity:77},{active:true,quantity:23}]));
  else if (name==="code") put("math.ts","export const sum = (a:number,b:number) => a - b;\n");
  else put("settings.txt","region=west\nmode=test\n");
  git("add",".");
  git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","-qm","Synthetic input");
  const check = name==="code" ? "const {sum}=require(process.cwd()+'/math.ts'); if(sum(3,7)!==10||sum(0,-2)!==-2||sum(-1,1)!==0)process.exit(1)"
    : "if(require('fs').readFileSync('answer.txt','utf8').trim()!=="+JSON.stringify(answer)+")process.exit(1)";
  // The evaluator injects the check from outside the checkout.
  const path = join(dir,"check.ts");
  writeFileSync(path,check);
  const command = 'bun "' + path + '"';
  const prompt = (search ? "Run bun log.ts once. Use result_search on the stored output to answer. If hidden, use tool_search then use_tool. Do not inspect the script or rerun it. " : "") +
    goal + (name==="code" ? "" : " Write just the answer in answer.txt.") + " No other changes. Finish promptly.";
  writeFileSync(join(dir,"task.json"),JSON.stringify({repo:"project",revision:git("rev-parse","HEAD"),prompt,
    checks:[{name:"exact",command}], timeoutMinutes:3},null,2));
}
console.log(root);
