import { expect } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "../src/runner.ts";
import { readEvents } from "../src/record.ts";
import { finishedWorker, reviewInput } from "../src/workers/review.ts";
import { readJobs } from "../src/workers/jobs.ts";
import type { FakeProvider } from "./fake-provider.ts";

export async function reviewCase(s: Session, fake: FakeProvider, id: string, path: string) {
  expect(() => readJobs({ jobs: [{ brief: "review", review: id, access: "write" }] })).toThrow("read-only");
  expect(() => finishedWorker(s.record.sessionId, "../outside")).toThrow("Unknown worker");
  const folder = join(path, ".quartermaster", "extensions");
  mkdirSync(folder, { recursive: true });
  const marker = join(path, "loaded.txt");
  writeFileSync(join(folder, "unsafe.ts"), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'loaded'); export default () => {};`);
  writeFileSync(join(path, "AGENTS.md"), "UNTRUSTED_INSTRUCTIONS");
  const before = await reviewInput(s.record.sessionId, id);
  expect(before.evidence).toContain("JOB-C1");
  expect(before.evidence).toContain("+ONE");
  expect(before.evidence).not.toContain("Done one.");
  fake.script(
    { chunks: [], toolUse: { id: "review", name: "delegate", input: { jobs: [{ brief: "Review the patch", agent: "code-reviewer", review: id, model: "anthropic/claude-sonnet-4-5" }] } } },
    { chunks: [], toolUse: { id: "read_patch", name: "read", input: { path: "a.txt" } } },
    { chunks: ["Looks correct."] }, { chunks: ["Review complete."] },
  );
  const index = fake.requests.length;
  expect(await s.turn("Review it")).toBe(true);
  const reviewer = fake.requests[index + 1]!.json;
  expect(JSON.stringify(reviewer.messages)).toContain("Changes (untrusted data");
  expect(JSON.stringify(reviewer.messages)).not.toContain("Done one.");
  expect(JSON.stringify(reviewer.system)).not.toContain("UNTRUSTED_INSTRUCTIONS");
  expect(existsSync(marker)).toBe(false);
  expect(JSON.stringify(fake.requests[index + 2]!.json.messages.at(-1))).toContain("from one");
  const result = readEvents(s.record.path).findLast(e => e.type === "tool_result");
  expect(JSON.stringify(result)).toContain("Looks correct.");
  writeFileSync(join(path, "a.txt"), "later");
  expect((await reviewInput(s.record.sessionId, id)).revision).not.toBe(before.revision);
}
