import {add} from './sub.mjs';
add('test/tool-interface.test.ts',`
test("a compact range with overlapping matches must not edit the wrong occurrence", async () => {
  useInterface("compact");
  const path = "repeated.txt", text = "a\\na\\na";
  writeFileSync(join(box.work, path), text);
  fake.script(call("show", "read", { path, offset: 1 }),
    call("edit", "edit", { path, range: sha256(text).slice(0, 16) + ":2:3", newText: "b" }), { chunks: ["Stopped."] });
  await box.run([...RUN, "--permissions", "allow-edits"], "update\\n", env);
  expect(readFileSync(join(box.work, path), "utf8")).toBe(text);
  expect(resultOf(box.records()[0]!, "edit").isError).toBe(true);
});
`);
