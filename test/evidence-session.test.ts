import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox } from "./harness.ts";
import { localCount } from "../src/inspect.ts";
import { sha256Of } from "../src/context/output-store.ts";

const run = ["run","--provider","anthropic","--model","claude-sonnet-4-5"];
const tokens = (json: unknown) => {
  const text = JSON.stringify(json);
  return localCount(text, sha256Of(text));
};

// Hold all model decisions fixed. An unused search must not cause a discovery
// request, and a continued session must keep its original tool interface.
for (const [name, file, source, answer, shared] of [
  ["inventory","inventory.json",'[{"active":true,"n":19},{"active":false,"n":77},{"active":true,"n":23}]',"42",true],
  ["region","settings.txt","region=west\nmode=test","west",true],
  ["code","math.ts","export const sum = (a:number,b:number) => a - b;","export const sum = (a:number,b:number) => a + b;",false],
] as const) {
  test("fixed " + name + " turn avoids lookup and retains the selected search on resume", async () => {
    const costs: number[] = [];
    for (const direct of [true,false]) {
      const box = sandbox();
      const fake = startFakeProvider();
      const env = {QM_ANTHROPIC_BASE_URL: fake.url};
      try {
        await box.run(["login","anthropic"],"sk-ant-test-0000-not-a-real-key\n");
        const config = join(box.home,"config.json");
        writeFileSync(config,JSON.stringify({contextPolicy:"maximum",summarisers:["evidence"],
          tools:{result_search:true,core:direct?["tasks","result_search"]:["tasks"],lookup:shared?["ls"]:[]}}));
        writeFileSync(join(box.work,file),source);
        fake.script(
          {chunks:[],toolUse:{name:"read",input:{path:file}}},
          {chunks:[],toolUse:{name:"write",input:{path:name==="code"?file:"answer.txt",content:answer}}},
          {chunks:["Done"]});
        expect((await box.run([...run,"--permissions","yolo"],"Check "+file+"\n",env)).code).toBe(0);
        expect(fake.requests).toHaveLength(3);
        const tools = fake.requests[0]!.json.tools;
        const schema = tools.find((t:any)=>t.name==="result_search")?.input_schema;
        if (direct) expect(schema.properties.sha256).toBeDefined();
        else if (shared) expect(schema).toBeUndefined();
        else expect(schema.properties.query).toBeDefined();
        costs.push(tokens(tools));
        const first = box.records()[0]![0]!;
        expect(first.previewRules).toContain("evidence");
        expect(first.lookup ?? []).toEqual(shared ? (direct?["ls"]:["ls","result_search"]) : []);
        writeFileSync(config,"{}");
        const args = {queries:[name==="code"?"sum":name==="region"?"region":"active"]};
        const call = direct ? {name:"result_search",input:args}
          : shared ? {name:"use_tool",input:{name:"result_search",arguments:args}}
          : {name:"result_search",input:{query:"sum"}};
        fake.script({chunks:[],toolUse:call},{chunks:["Found"]});
        expect((await box.run(["run","--continue",String(first.sessionId)],"Recall\n",env)).code).toBe(0);
        expect(fake.requests[3]!.json.tools).toEqual(tools);
        const result = (box.records()[0]!.filter(e=>e.type==="tool_result").at(-1)!.message as any);
        expect(result.isError).toBeFalsy();
        expect(result.content[0].text).toContain(source.split("\n")[0]!);
      } finally { await fake.stop(); box.cleanup(); }
    }
    expect(costs[1]!).toBeLessThan(costs[0]!);
    console.log(name, "resident vs demand tool tokens", ...costs);
  }, 60_000);
}
