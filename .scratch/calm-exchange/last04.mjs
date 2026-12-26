import {sub,add} from './sub.mjs';
const p='test/tool-interface.test.ts';
sub(p,'takes default, short or file','takes default, short, file or compact');
sub(p,'(default, short, file)','(default, short, file, compact)');
add(p,`
test("compact selectors require normal edit approval, with actual old text in the question", async () => {
  useInterface("compact");
  const path = "code.txt", text = "old content\\n";
  writeFileSync(join(box.work, path), text);
  fake.script(call("show", "read", { path, offset: 1 }),
    call("edit", "edit", { path, range: sha256(text).slice(0, 16) + ":1:1", newText: "new" }), { chunks: ["Stopped."] });
  const result = await box.run(RUN, "update\\nn\\n", env);
  expect(result.stdout).toContain("Permission needed to edit code.txt, replacing:");
  expect(result.stdout).toContain("old content");
  expect(readFileSync(join(box.work, path), "utf8")).toBe(text);
  expect(resultOf(box.records()[0]!, "edit").isError).toBe(true);
});
`);
add('test/eval-run.test.ts',`
test("an explicit recovery prompt gets one correction turn after a required regression", async () => {
  writeTask("recover", { prompt: "Fix it.", recoveryPrompt: "Correct the failed check.", checks: [absent("tidy", "stray.txt")] });
  fake.script(...writesThenDone("stray.txt", "oops"), { chunks: ["Still broken."] });
  const result = await runEvaluation({ suite: join(suite, "recover"), provider: "anthropic", model: MODEL,
    overrides: { adaptiveThinking: true }, runsDir, ...io() });
  if (!result.ran) throw new Error("not run");
  expect(result.run.trials[0]).toMatchObject({ outcome: "regression", requests: 3, accounting: { revision } });
  expect(fake.requests).toHaveLength(3);
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain("Correct the failed check.");
  expect(fake.requests[2]!.json.thinking.budget_tokens).toBeGreaterThan(fake.requests[0]!.json.thinking.budget_tokens);
}, 30_000);
`);
sub('src/eval/compare.ts','  if (!oneSuite) out.push',`  const captures = [...a.trials, ...b.trials];
  if (captures.some(t => t.accounting?.workers)) out.push("> Usage includes worker sessions. Tool and retry statistics from the linked records describe chiefs only.", "");
  if (captures.some(t => !t.accounting?.complete)) out.push("> Some trials have incomplete or legacy usage accounting. Do not infer savings from these totals.", "");
  if (!oneSuite) out.push`);
sub('src/eval/compare.ts','  const acting = new Map<string, string>();','  const generated = new Map<string, unknown>();\n  const acting = new Map<string, string>();');
sub('src/eval/compare.ts','    if (event.type === "request_retry" &&',`    if (event.type === "assistant_message") {
      const parts = (event.message as { content?: unknown })?.content;
      if (Array.isArray(parts)) for (const part of parts) if (part?.type === "toolCall") generated.set(part.id, part.arguments);
    }
    if (event.type === "request_retry" &&`);
sub('src/eval/compare.ts','JSON.stringify(event.arguments ?? {}).length','JSON.stringify(generated.get(String(event.toolCallId)) ?? event.arguments ?? {}).length');
