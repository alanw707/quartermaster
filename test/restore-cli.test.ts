import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import { sha256 } from "../src/checkpoints/store.ts";

// `qm changes` and `qm restore` (milestone eight, ticket 05), over the fake provider: a session edits a file
// the developer had and writes a new one; the developer edits the file too; the restore undoes only the
// session's work. The sandbox's cleanup runs the rebuild check (ADR-0013) over the record with its `restored`.

let box: Sandbox | undefined;
let fake: FakeProvider | undefined;

afterEach(async () => {
  await fake?.stop();
  fake = undefined;
  box?.cleanup();
  box = undefined;
});

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join("");

/** A session that, in turn 1, edits line 3 of the developer's `a.txt` and writes `new.txt`; its id. */
async function sessionThatChangesFiles(two = false): Promise<string> {
  box = sandbox();
  fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  writeFileSync(join(box.work, "a.txt"), numbered(20));
  fake.script(
    call("r1", "read", { path: "a.txt" }),
    call("e1", "edit", { path: "a.txt", oldText: "line 3\n", newText: "line three\n" }),
    ...(two ? [call("e2", "edit", { path: "a.txt", oldText: "line 18\n", newText: "eighteen\n" })] : []),
    call("w1", "write", { path: "new.txt", content: "made by the session\n" }),
    { chunks: ["Done."] },
  );
  const run = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"], "change the files\n", {
    QM_ANTHROPIC_BASE_URL: fake.url,
  });
  expect(run.code).toBe(0);
  if (!two) expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe(numbered(20).replace("line 3\n", "line three\n"));
  return String(box.records()[0]![0]!.sessionId);
}

const restoredOf = () => box!.records()[0]!.filter((event) => event.type === "restored");

test("qm changes prints the turn's files with their diffs", async () => {
  const id = await sessionThatChangesFiles();
  const changes = await box!.run(["changes", id]);
  expect(changes.code).toBe(0);
  expect(changes.stdout).toContain("Turn 1");
  expect(changes.stdout).toContain("a.txt  changed by edit (e1)");
  expect(changes.stdout).toContain("-line 3");
  expect(changes.stdout).toContain("+line three");
  expect(changes.stdout).toContain("new.txt  created by write (w1)");
  expect(changes.stdout).toContain("+made by the session");
  expect((await box!.run(["changes", id, "--turn", "2"])).stdout).toContain("recorded no file changes in turn 2");
}, 60_000);

test("qm restore --turn 1 --yes undoes the session's edit and keeps the developer's", async () => {
  const id = await sessionThatChangesFiles();
  // The developer edits another part of the file.
  const developers = numbered(20).replace("line 3\n", "line three\n").replace("line 18\n", "the developer's line 18\n");
  writeFileSync(join(box!.work, "a.txt"), developers);

  const restore = await box!.run(["restore", id, "--turn", "1", "--yes"]);
  expect(restore.stderr).toBe("");
  expect(restore.code).toBe(0);
  expect(restore.stdout).toContain("a.txt: restored");
  expect(restore.stdout).toContain("new.txt: restored (deleted)");
  expect(restore.stdout).toContain("Restored 2 files: a.txt, new.txt.");
  expect(readFileSync(join(box!.work, "a.txt"), "utf8")).toBe(numbered(20).replace("line 18\n", "the developer's line 18\n"));
  expect(existsSync(join(box!.work, "new.txt"))).toBe(false);

  const [restored] = restoredOf();
  expect(restored).toMatchObject({
    turn: 1,
    toolCallIds: ["e1", "w1"],
    files: [
      { path: "a.txt", result: "applied", before: sha256(developers), after: sha256(numbered(20).replace("line 18\n", "the developer's line 18\n")) },
      { path: "new.txt", result: "applied", before: sha256("made by the session\n"), after: null },
    ],
  });
  // Restored after the session's end, numbered on.
  const events = box!.records()[0]!;
  expect(events.at(-1)!.type).toBe("restored");
  expect(events.at(-1)!.seq).toBe(events.at(-2)!.seq + 1);
}, 60_000);

test("an overlapping edit is a conflict: the file is left unchanged, the rest is restored", async () => {
  const id = await sessionThatChangesFiles();
  const developers = numbered(20).replace("line 3\n", "line three, and the developer's\n");
  writeFileSync(join(box!.work, "a.txt"), developers);

  const restore = await box!.run(["restore", id, "--turn", "1", "--yes"]);
  expect(restore.code).toBe(2);
  expect(restore.stdout).toContain("a.txt: conflict, left alone");
  expect(restore.stdout).toContain("+line three");
  expect(restore.stdout).toContain("line three, and the developer's");
  expect(restore.stdout).toContain("Left alone: a.txt.");
  expect(readFileSync(join(box!.work, "a.txt"), "utf8")).toBe(developers);
  expect(existsSync(join(box!.work, "new.txt"))).toBe(false);
  expect(restoredOf()[0]).toMatchObject({ files: [{ path: "a.txt", result: "conflict" }, { path: "new.txt", result: "applied" }] });
}, 60_000);

test("qm restore asks first; no is nothing written and nothing recorded", async () => {
  const id = await sessionThatChangesFiles();
  const before = readFileSync(join(box!.work, "a.txt"), "utf8");
  const restore = await box!.run(["restore", id, "--turn", "1", "--file", "a.txt"], "n\n");
  expect(restore.code).toBe(1);
  expect(restore.stdout).toContain("Restore 1 file? [y/N]");
  expect(restore.stdout).not.toContain("new.txt");
  expect(readFileSync(join(box!.work, "a.txt"), "utf8")).toBe(before);
  expect(restoredOf()).toHaveLength(0);

  const yes = await box!.run(["restore", id, "--turn", "1", "--file", "a.txt"], "y\n");
  expect(yes.code).toBe(0);
  expect(readFileSync(join(box!.work, "a.txt"), "utf8")).toBe(numbered(20));
  expect(existsSync(join(box!.work, "new.txt"))).toBe(true);
  expect(restoredOf()[0]).toMatchObject({ turn: 1, file: "a.txt", toolCallIds: ["e1"] });
}, 60_000);

test("qm restore --partial previews one file, requires a decision and reports residual conflicts", async () => {
  const id = await sessionThatChangesFiles(true);
  const path = join(box!.work, "a.txt");
  const mixed = numbered(20).replace("line 3\n", "developer edit\n").replace("line 18\n", "eighteen\n");
  writeFileSync(path, mixed);
  const args = ["restore", id, "--turn", "1", "--file", "a.txt", "--partial"];
  const declined = await box!.run(args, "n\n");
  expect(declined.code).toBe(1);
  expect(declined.stdout).toContain("-eighteen");
  expect(readFileSync(path, "utf8")).toBe(mixed);
  const accepted = await box!.run(args, "yes\n");
  expect(accepted.code).toBe(2);
  expect(accepted.stdout).toContain("Conflicts remain.");
  expect(readFileSync(path, "utf8")).toBe(numbered(20).replace("line 3\n", "developer edit\n"));
  expect(restoredOf()[0]!.files).toMatchObject([{ result: "applied", partial: true }]);
}, 60_000);
