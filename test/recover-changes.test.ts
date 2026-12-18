import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { killProcessTree } from "../src/tools/shell.ts";
import { sha256 } from "../src/checkpoints/store.ts";

/**
 * After a crash (milestone eight, ticket 09): a `write` or `edit` call that has
 * a `tool_call` but no `tool_result` is reconciled at recovery. The file's hash
 * now is compared with the call's before and after: its change found is
 * recorded as `file_changed { recovered: true }` before the call's synthetic
 * result; a file as it was gets nothing.
 *
 * qm is killed in the middle of a shell command, and the record is then made
 * to say the cut-off call was a `write` or `edit` (a crash between a file's
 * replacement and its result cannot be timed from outside).
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let box: Sandbox;
let fake: FakeProvider;

afterEach(async () => {
  await fake?.stop();
  box?.cleanup();
});

const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];

/**
 * A session that wrote `a.txt` ("one\n") and was killed while its next call
 * ran; the record then says that call was `name` with `args`, and `disk` sets
 * the files as the crash left them. Returns the session id.
 */
async function crashedCall(name: string, args: Record<string, unknown>, disk: () => void): Promise<string> {
  box = sandbox();
  fake = startFakeProvider();
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ permissionLevel: "yolo" }));
  fake.script(
    { chunks: [], toolUse: { id: "toolu_write", name: "write", input: { path: "a.txt", content: "one\n" } } },
    { chunks: ["Running it."], toolUse: { id: "toolu_cut", name: "shell", input: { command: "Start-Sleep 60" } } },
  );
  const child = box.spawn(RUN, env);
  child.stdin.write("go\n");
  child.stdin.flush();
  for (const end = Date.now() + 20_000; ofType(box.records()[0] ?? [], "tool_call").length < 2; await Bun.sleep(20)) {
    if (Date.now() > end) throw new Error("the session never got that far");
  }
  await killProcessTree(child.pid);
  await child.exited;
  const id = String(box.records()[0]![0]!.sessionId);

  const path = join(box.home, "sessions", `${id}.jsonl`);
  const lines = readFileSync(path, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  const callEvent = lines.find((event) => event.type === "tool_call" && event.toolCallId === "toolu_cut");
  callEvent.name = name;
  callEvent.arguments = args;
  const reply = lines.findLast((event) => event.type === "assistant_message");
  const part = reply.message.content.find((one: any) => one.type === "toolCall" && one.id === "toolu_cut");
  part.name = name;
  part.arguments = args;
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  disk();

  fake.script({ chunks: ["Carrying on."] });
  const continued = await box.run(["run", "--continue", id], "carry on\n", env);
  expect(continued.code).toBe(0);
  return id;
}

/** The recovered changes of the cut-off call, checked to come right before its synthetic result. */
function recovered(): any[] {
  const events = box.records()[0]!;
  const changes = ofType(events, "file_changed").filter((event) => event.toolCallId === "toolu_cut");
  const result = ofType(events, "tool_result").find((event) => event.message.toolCallId === "toolu_cut");
  expect(result).toMatchObject({ recovered: true });
  for (const change of changes) expect(change.seq).toBeLessThan(result.seq);
  expect(checkRecord(events)).toEqual([]);
  return changes;
}

const blob = (hash: string) => {
  const projects = join(box.home, "checkpoints");
  for (const project of readdirSync(projects)) {
    const file = join(projects, project, "blobs", hash);
    if (existsSync(file)) return readFileSync(file, "utf8");
  }
  return undefined;
};

test("an edit cut off after it replaced its file is recorded as found, recovered, with both contents stored", async () => {
  await crashedCall("edit", { path: "a.txt", oldText: "one", newText: "two" }, () => writeFileSync(join(box.work, "a.txt"), "two\n"));
  const changes = recovered();
  expect(changes).toEqual([
    expect.objectContaining({ path: "a.txt", before: sha256("one\n"), after: sha256("two\n"), by: "edit", stored: true, recovered: true }),
  ]);
  expect(blob(sha256("one\n"))).toBe("one\n");
  expect(blob(sha256("two\n"))).toBe("two\n");
}, 60_000);

test("an edit cut off before it changed its file records nothing", async () => {
  await crashedCall("edit", { path: "a.txt", oldText: "one", newText: "two" }, () => {});
  expect(recovered()).toEqual([]);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe("one\n");
}, 60_000);

test("a write cut off after it created its file is recorded as a new file, recovered", async () => {
  await crashedCall("write", { path: "b.txt", content: "bee\n" }, () => writeFileSync(join(box.work, "b.txt"), "bee\n"));
  expect(recovered()).toEqual([expect.objectContaining({ path: "b.txt", before: null, after: sha256("bee\n"), by: "write", stored: true, recovered: true })]);
}, 60_000);

test("a write cut off before it created its file records nothing", async () => {
  await crashedCall("write", { path: "b.txt", content: "bee\n" }, () => {});
  expect(recovered()).toEqual([]);
}, 60_000);

test("a write over a file someone else changed is recorded with the file as found, its content stored", async () => {
  await crashedCall("write", { path: "a.txt", content: "mine\n" }, () => writeFileSync(join(box.work, "a.txt"), "theirs\n"));
  expect(recovered()).toEqual([
    expect.objectContaining({ path: "a.txt", before: sha256("one\n"), after: sha256("theirs\n"), by: "write", stored: true, recovered: true }),
  ]);
  expect(blob(sha256("theirs\n"))).toBe("theirs\n");
}, 60_000);

test("a killed shell and later user edits are reviewable but cannot be restored as the agent's work", async () => {
  box = sandbox();
  fake = startFakeProvider();
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ permissionLevel: "yolo" }));
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: box.work });
    expect(run.exitCode).toBe(0);
  };
  git("init", "-q", "-b", "main");
  const a = join(box.work, "a.txt");
  const b = join(box.work, "b.txt");
  writeFileSync(a, "base\n");
  writeFileSync(b, "base\n");
  git("add", ".");
  git("commit", "-qm", "first");
  writeFileSync(a, "dirty before\n");
  fake.script({ chunks: [], toolUse: { id: "toolu_cut", name: "shell", input: {
    command: "[IO.File]::WriteAllText((Join-Path $PWD 'a.txt'), 'shell wrote'); Start-Sleep 60",
  } } });
  const child = box.spawn(RUN, env);
  try {
    child.stdin.write("go\n");
    child.stdin.flush();
    for (const end = Date.now() + 20_000; readFileSync(a, "utf8") !== "shell wrote"; await Bun.sleep(25)) {
      if (Date.now() > end) throw Error("Shell never reached its write");
    }
  } finally {
    await killProcessTree(child.pid);
    await child.exited;
  }
  writeFileSync(b, "developer wrote\n");
  const id = String(box.records()[0]![0]!.sessionId);
  fake.script({ chunks: ["Continuing."] });
  expect((await box.run(["run", "--continue", id], "go on\n", env)).code).toBe(0);
  expect(recovered()).toEqual([]);
  const [review] = ofType(box.records()[0]!, "shell_review");
  expect(review.turn).toBe(1);
  expect(review.files).toContainEqual(expect.objectContaining({ path: "a.txt", before: sha256("dirty before\n"), after: sha256("shell wrote") }));
  expect(review.files).toContainEqual(expect.objectContaining({ path: "b.txt", before: sha256("base\n"), after: sha256("developer wrote\n") }));
  const output = (await box.run(["changes", id, "--turn", "1"])).stdout;
  expect(output).toContain("Review them manually");
  expect(output).toContain("-dirty before");
  expect(output).toContain("+developer wrote");
  expect((await box.run(["restore", id, "--turn", "1", "--yes"])).code).toBe(2);
  expect(readFileSync(a, "utf8")).toBe("shell wrote");
  expect(readFileSync(b, "utf8")).toBe("developer wrote\n");
}, 60_000);
