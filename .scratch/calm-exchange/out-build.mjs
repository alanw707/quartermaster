import fs from 'node:fs';
function sub(p,a,b){let s=fs.readFileSync(p,'utf8');if(s.split(a).length!==2)throw Error(a);fs.writeFileSync(p,s.replace(a,b))}
sub('src/output-profile.ts','readonly Pick<CostReport, "turns">[] & readonly { depth: number }[]','readonly (Pick<CostReport, "turns"> & { depth: number })[]')
sub('src/serve/inspector-api.ts','import { contextLimitOf }','import { outputProfile } from "../output-profile.ts";\nimport { contextLimitOf }')
sub('src/serve/inspector-api.ts','  router.get("/api/sessions/:id/requests",',`  router.get("/api/sessions/:id/output-profile", async ({ params }) => {
    const record = await openRecord(params.id!, undefined, "request-list");
    return json(outputProfile(record.events));
  });

  router.get("/api/sessions/:id/requests",`)
sub('ui/components/tree-total.tsx','import { Coverage }',`import { treeOutput } from "../../src/output-profile.ts";
import type { CostReport } from "../../src/sessions.ts";
import { count } from "../format.ts";
import { Coverage }`)
sub('ui/components/tree-total.tsx','type TreeSession = { depth:', 'type TreeSession = Pick<CostReport, "turns"> & { depth:')
sub('ui/components/tree-total.tsx','  const totals =','  const output = treeOutput(tree.sessions);\n  const totals =')
sub('ui/components/tree-total.tsx','      <table class="tree-sessions">',`      <p class="tree-output">{count(output.total)} recorded output tokens · {count(output.chief)} chief · {count(output.workers)} workers
        {output.localTurns > 0 && " (includes local estimates)"}</p>
      <table class="tree-sessions">`)
sub('ui/views/usage.tsx','import { SessionSavings }','import { OutputDetails } from "../components/output-details.tsx";\nimport { SessionSavings }')
sub('ui/views/usage.tsx','      {cost.turns.length > 0 && <details class="usage-turns">',`      {cost.turns.length > 0 && <OutputDetails key={id} id={id} turns={cost.turns} />}
      {cost.turns.length > 0 && <details class="usage-turns">`)
sub('test/ui.test.ts','  expect(await page.locator(".usage-turns").getAttribute',`  const profile = page.locator(".output-details");
  expect(await profile.getAttribute("open")).toBeNull();
  await profile.locator("summary").press("Enter");
  await profile.getByText("1 tool call", { exact: false }).waitFor();
  expect(await profile.textContent()).toContain("30 reported output tokens");
  expect(await profile.textContent()).toContain("16 characters");
  expect(await profile.textContent()).not.toContain("notes.txt");
  expect(await page.locator(".usage-turns").getAttribute`)
sub('test/ui-tree.test.ts','  expect(await total.locator(".tree-totals li")',`  expect(await total.locator(".tree-output").textContent()).toContain("200 workers");
  expect(await total.locator(".tree-totals li")`)
