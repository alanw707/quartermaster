import {add,sub} from './sub.mjs';
const p='test/serve-inspector.test.ts';sub(p,'import { afterEach,',`import { historyRead } from "../src/serve/history.ts";
import { recordRevision } from "../src/sessions.ts";
import { afterEach,`);
add(p,`
test("queued output profiles use the latest worker snapshot and preserve damaged line diagnostics", async () => {
  fake.script({ chunks: ["Hello"], usage: { input: 200, output: 14 } });
  const id = await session(SONNET, "go\\n");
  const path = box.recordFiles()[0]!;
  const revision = recordRevision(path);
  const lines = readFileSync(path, "utf8").trimEnd().split("\\n");
  writeFileSync(path, lines.slice(0, -1).join("\\n") + "\\n");
  expect(await historyRead({ mode: "output-profile", path, revision })).toMatchObject({ reported: 14 });
  box.skipRebuildCheck("Deliberately invalid middle line");
  lines.splice(3, 0, "not JSON");
  writeFileSync(path, lines.join("\\n") + "\\n");
  core = await serve(box);
  const response = await core.api(\x60/api/sessions/\x24{id}/output-profile\x60);
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ line: 4 });
});
`);
sub('test/output-profile.test.ts','import { treeOutput }','import { allRequests } from "../src/inspect.ts";\nimport { treeOutput }');
add('test/output-profile.test.ts',`
test("Inspector only labels actual retries after a credential renewal", () => {
  const requests = allRequests(record(
    { type: "request", index: 1 }, { type: "request_retry", request: 1, waitFrom: "renewed-token" },
    { type: "request", index: 2 }, { type: "request_retry", request: 2, waitFrom: "backoff" },
    { type: "request", index: 3 },
  ));
  expect(requests.map(r => r.retry)).toEqual([false, false, true]);
});
`);
