import {sub,add} from './sub.mjs';
const p='test/tool-interface.test.ts';
sub(p,'import { afterEach,','import { sha256 } from "../src/checkpoints/store.ts";\nimport { afterEach,');
add(p,`
test("compact edits and task status changes expand locally without rewriting model output", async () => {
  useInterface("compact");
  const path = "example.txt";
  const text = "first\\r\\n" + "middle".repeat(100) + "\\r\\nlast";
  const range = sha256(text).slice(0, 16) + ":2:2";
  writeFileSync(join(box.work, path), text);
  fake.script(
    call("missing", "edit", { path, range, newText: "wrong" }),
    call("show", "read", { path, offset: 2, limit: 1 }),
    call("bad", "edit", { path, range: range.slice(0, 16) + ":1:2", newText: "wrong" }),
    call("change", "edit", { path, range, newText: "short" }),
    call("stale", "edit", { path, range, newText: "wrong" }),
    call("plan", "tasks", { items: [{ content: "First", status: "in_progress" }, { content: "Next", status: "pending" }] }),
    call("invalid", "tasks", { statuses: "d" }),
    call("progress", "tasks", { statuses: "dw" }),
    { chunks: ["Done."] },
  );
  const result = await box.run([...RUN, "--permissions", "allow-edits"], "update\\n", env);
  expect(result.code).toBe(0);
  const events = box.records()[0]!;
  expect(resultOf(events, "show").content[0].text).toContain("snapshot " + range.slice(0, 16));
  for (const id of ["missing", "bad", "stale", "invalid"]) expect(resultOf(events, id).isError).toBe(true);
  expect(resultOf(events, "change").isError).toBe(false);
  expect(readFileSync(join(box.work, path), "utf8")).toBe("first\\r\\nshort\\r\\nlast");
  expect(events.filter(e => e.type === "file_changed")).toHaveLength(1);
  expect(events.find(e => e.type === "tool_call" && e.toolCallId === "change")!.arguments).toEqual({ path, oldText: "middle".repeat(100), newText: "short" });
  expect(resultOf(events, "progress").details.items).toEqual([{ content: "First", status: "done" }, { content: "Next", status: "in_progress" }]);
  expect(resultOf(events, "plan").details.items[0].status).toBe("in_progress");
  expect(JSON.stringify(fake.requests.at(-1)!.json.messages)).toContain(range);
}, 30_000);
`);
sub('src/output-profile.ts','} else if (op === "write" && typeof args.content',`} else if (op === "edit" && typeof args.range === "string" && typeof args.newText === "string") {
        edits++;
        chars.replacement += escapedLength(args.newText);
      } else if (op === "write" && typeof args.content`);
