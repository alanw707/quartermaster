import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyRestore, changeTurns, changesOf, planRestore, readIn, selectPartial, type ChangeToUndo, type FilePlan } from "../src/checkpoints/restore.ts";
import { sha256 } from "../src/checkpoints/store.ts";
import { appendToIdleRecord, newSessionId, readEvents, RecordBusy, SessionRecord, type SessionEvent } from "../src/record.ts";
import { markRunning, unmarkRunning } from "../src/running-mark.ts";

// Restore (milestone eight, ticket 05): the pure plan, over an in-memory folder and store.

/** A store of the given contents, by SHA-256. */
function blobs(...contents: string[]) {
  const map = new Map(contents.map((content) => [sha256(content), Buffer.from(content)]));
  return (sha: string) => map.get(sha);
}

/** A folder of the given files. */
const folder = (files: Record<string, string>) => (path: string) => (path in files ? Buffer.from(files[path]!) : null);

let seq = 0;
function change(toolCallId: string, path: string, before: string | null, after: string | null, extra: Partial<ChangeToUndo> = {}): ChangeToUndo {
  return { toolCallId, path, before: before === null ? null : sha256(before), after: after === null ? null : sha256(after), by: "edit", stored: true, turn: 1, seq: seq++, ...extra };
}

const lines = (...each: string[]) => each.map((line) => line + "\n").join("");
const ten = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

const only = (plan: { files: FilePlan[] }) => {
  expect(plan.files).toHaveLength(1);
  return plan.files[0]!;
};

test("a change the file still shows as it left it is undone exactly", () => {
  const before = lines("a", "b", "c");
  const after = lines("a", "B", "c");
  const file = only(planRestore([change("e1", "x.txt", before, after)], folder({ "x.txt": after }), blobs(before, after)));
  expect(file.result).toBe("applied");
  if (file.result !== "applied") return;
  expect(file.content).toBe(before);
  expect(file.diff).toContain("-B");
  expect(file.diff).toContain("+b");
  expect(file.current).toBe(sha256(after));
});

test("a later edit elsewhere in the file is kept; only the change's lines are undone", () => {
  const before = lines(...ten(20));
  const after = before.replace("line 3\n", "line three\n");
  const now = after.replace("line 18\n", "the developer's line 18\n");
  const file = only(planRestore([change("e1", "x.txt", before, after)], folder({ "x.txt": now }), blobs(before, after)));
  expect(file.result).toBe("applied");
  if (file.result !== "applied") return;
  expect(file.content).toBe(before.replace("line 18\n", "the developer's line 18\n"));
});

test("an edit since to the same lines is a conflict, with the hunk and what the file has now", () => {
  const before = lines(...ten(10));
  const after = before.replace("line 5\n", "line five\n");
  const now = after.replace("line five\n", "line FIVE, the developer's\n");
  const file = only(planRestore([change("e1", "x.txt", before, after)], folder({ "x.txt": now }), blobs(before, after)));
  expect(file.result).toBe("conflict");
  if (file.result !== "conflict") return;
  expect(file.conflicts).toHaveLength(1);
  expect(file.conflicts[0]!.toolCallId).toBe("e1");
  expect(file.conflicts[0]!.changeDid).toContain("-line 5");
  expect(file.conflicts[0]!.changeDid).toContain("+line five");
  expect(file.conflicts[0]!.fileNow).toContain("line FIVE, the developer's");
});

test("a conflict writes nothing: applyRestore leaves the file as it is", () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-restore-"));
  try {
    const before = lines("a", "b", "c");
    const after = lines("a", "B", "c");
    const now = lines("a", "B!", "c");
    writeFileSync(join(dir, "x.txt"), now);
    const plan = planRestore([change("e1", "x.txt", before, after)], readIn(dir), blobs(before, after));
    const done = applyRestore(plan, dir);
    expect(done).toEqual([{ path: "x.txt", result: "conflict", before: sha256(now), after: sha256(now) }]);
    expect(readFileSync(join(dir, "x.txt"), "utf8")).toBe(now);
    expect(existsSync(join(dir, "x.txt.lock"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file the change created is deleted while it is as created, and a conflict once changed since", () => {
  const created = lines("new");
  const clean = only(planRestore([change("w1", "n.txt", null, created, { by: "write" })], folder({ "n.txt": created }), blobs(created)));
  expect(clean.result).toBe("applied");
  if (clean.result === "applied") expect(clean.content).toBeNull();

  const edited = only(planRestore([change("w1", "n.txt", null, created, { by: "write" })], folder({ "n.txt": lines("new", "more") }), blobs(created)));
  expect(edited.result).toBe("conflict");

  const gone = only(planRestore([change("w1", "n.txt", null, created, { by: "write" })], folder({}), blobs(created)));
  expect(gone).toMatchObject({ result: "skipped", reason: "its changes are undone already" });
});

test("a file the change deleted is recreated while it is absent, and a conflict once there again", () => {
  const before = lines("kept");
  const clean = only(planRestore([change("s1", "d.txt", before, null, { by: "shell" })], folder({}), blobs(before)));
  expect(clean.result).toBe("applied");
  if (clean.result === "applied") expect(clean.content).toBe(before);

  const back = only(planRestore([change("s1", "d.txt", before, null, { by: "shell" })], folder({ "d.txt": lines("other") }), blobs(before)));
  expect(back.result).toBe("conflict");
});

test("several calls are undone in reverse call order, back to before the first", () => {
  const v0 = lines(...ten(12));
  const v1 = v0.replace("line 2\n", "line two\n");
  const v2 = v1.replace("line two\n", "line 2, twice changed\n");
  const v3 = v2.replace("line 10\n", "line ten\n");
  // The developer changed line 6 after the session.
  const now = v3.replace("line 6\n", "line six, the developer's\n");
  const changes = [change("e1", "x.txt", v0, v1), change("e2", "x.txt", v1, v2), change("e3", "x.txt", v2, v3)];
  const file = only(planRestore(changes, folder({ "x.txt": now }), blobs(v0, v1, v2, v3)));
  expect(file.result).toBe("applied");
  if (file.result !== "applied") return;
  expect(file.content).toBe(v0.replace("line 6\n", "line six, the developer's\n"));
  expect(file.toolCallIds).toEqual(["e1", "e2", "e3"]);
  // Out of order they would not apply: e1's after lines are gone until e2 is undone.
  const wrongOrder = planRestore([changes[1]!, changes[0]!].map((c, i) => ({ ...c, seq: i })), folder({ "x.txt": v2 }), blobs(v0, v1, v2));
  expect(only(wrongOrder).result).toBe("conflict");
});

test("a created then edited file is deleted when undone across both calls", () => {
  const a = lines("one");
  const b = lines("one", "two");
  const file = only(planRestore([change("w1", "n.txt", null, a, { by: "write" }), change("e1", "n.txt", a, b)], folder({ "n.txt": b }), blobs(a, b)));
  expect(file).toMatchObject({ result: "applied", content: null });
});

test("a change whose contents were not stored, or are missing from the store, is skipped with the reason", () => {
  const before = lines("a");
  const after = lines("b");
  const notStored = only(planRestore([change("e1", "big.bin", before, after, { stored: false })], folder({ "big.bin": after }), blobs()));
  expect(notStored).toMatchObject({ result: "skipped", reason: "its contents were not stored (a binary file, or over 10 MB)" });
  const missing = only(planRestore([change("e1", "x.txt", before, after)], folder({ "x.txt": after }), blobs(after)));
  expect(missing).toMatchObject({ result: "skipped", reason: "its contents are missing from the checkpoint store" });
  const binary = only(planRestore([change("e1", "x.txt", before, after)], () => Buffer.from([1, 0, 2]), blobs(before, after)));
  expect(binary).toMatchObject({ result: "skipped", reason: "the file is now binary or over 10 MB" });
});

test("each file is planned on its own: one conflict leaves the others applied", () => {
  const a0 = lines("a");
  const a1 = lines("A");
  const b0 = lines("b");
  const b1 = lines("B");
  const plan = planRestore([change("e1", "a.txt", a0, a1), change("e2", "b.txt", b0, b1)], folder({ "a.txt": a1, "b.txt": lines("B!") }), blobs(a0, a1, b0, b1));
  expect(plan.files.map((file) => [file.path, file.result])).toEqual([
    ["a.txt", "applied"],
    ["b.txt", "conflict"],
  ]);
});

test("applyRestore writes, deletes and recreates as planned, and leaves a file changed meanwhile alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-restore-"));
  try {
    const e0 = lines("x");
    const e1 = lines("y");
    const created = lines("new");
    const deleted = lines("old");
    writeFileSync(join(dir, "e.txt"), e1);
    writeFileSync(join(dir, "n.txt"), created);
    writeFileSync(join(dir, "m.txt"), e1);
    const changes = [
      change("e1", "e.txt", e0, e1),
      change("w1", "n.txt", null, created),
      change("s1", "sub/d.txt", deleted, null),
      change("e2", "m.txt", e0, e1),
    ];
    const plan = planRestore(changes, readIn(dir), blobs(e0, e1, created, deleted));
    expect(plan.files.every((file) => file.result === "applied")).toBe(true);
    // Changed between the plan and the write.
    writeFileSync(join(dir, "m.txt"), lines("z"));
    const done = applyRestore(plan, dir);
    expect(done.map((file) => [file.path, file.result])).toEqual([
      ["e.txt", "applied"],
      ["n.txt", "applied"],
      ["sub/d.txt", "applied"],
      ["m.txt", "changed"],
    ]);
    expect(readFileSync(join(dir, "e.txt"), "utf8")).toBe(e0);
    expect(existsSync(join(dir, "n.txt"))).toBe(false);
    expect(readFileSync(join(dir, "sub", "d.txt"), "utf8")).toBe(deleted);
    expect(readFileSync(join(dir, "m.txt"), "utf8")).toBe(lines("z"));
    expect(done[0]).toMatchObject({ before: sha256(e1), after: sha256(e0) });
    expect(done[1]).toMatchObject({ before: sha256(created), after: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("changesOf gives each file_changed its turn and filters by turn, call and file", () => {
  const ev = (type: string, fields: Record<string, unknown> = {}) => ({ seq: seq++, time: "", type, ...fields }) as SessionEvent;
  const fc = (id: string, path: string) => ev("file_changed", { toolCallId: id, path, before: null, after: sha256(id), by: "write", stored: true });
  const events = [
    ev("session_start"),
    fc("a", "one.txt"),
    fc("b", "two.txt"),
    ev("turn_usage", { turn: 1 }),
    ev("session_end"),
    ev("session_resumed"),
    fc("c", "one.txt"),
    ev("turn_usage", { turn: 2 }),
    fc("d", "Sub/Three.txt"),
  ];
  expect(changesOf(events).map((c) => [c.toolCallId, c.turn])).toEqual([
    ["a", 1],
    ["b", 1],
    ["c", 2],
    ["d", 3],
  ]);
  expect(changesOf(events, { turn: 1 }).map((c) => c.toolCallId)).toEqual(["a", "b"]);
  expect(changesOf(events, { file: "one.txt" }).map((c) => c.toolCallId)).toEqual(["a", "c"]);
  expect(changesOf(events, { file: "./sub\\Three.txt" }).map((c) => c.toolCallId)).toEqual(process.platform === "win32" ? ["d"] : []);
  expect(changesOf(events, { toolCallIds: ["b", "c"], turn: 2 }).map((c) => c.toolCallId)).toEqual(["c"]);
});


test("appendToIdleRecord appends to an ended record, numbered on, and refuses a running or torn one", async () => {
  const home = mkdtempSync(join(tmpdir(), "qm-restore-home-"));
  const saved = process.env.QM_HOME;
  process.env.QM_HOME = home;
  try {
    const record = new SessionRecord(newSessionId());
    record.append("session_start", { sessionId: record.sessionId });
    markRunning(record.sessionId);
    await expect(appendToIdleRecord(record.path, "restored", { files: [] })).rejects.toThrow(RecordBusy);
    unmarkRunning(record.sessionId);
    record.append("session_end", { reason: "user_exit" });
    // Running here, as `qm serve` knows its live sessions.
    await expect(appendToIdleRecord(record.path, "restored", { files: [] }, () => true)).rejects.toThrow(RecordBusy);
    let made = false;
    const event = await appendToIdleRecord(record.path, "restored", () => {
      made = true;
      return { files: [] };
    });
    expect(made).toBe(true);
    expect(readEvents(record.path).map((e) => [e.seq, e.type])).toEqual([
      [0, "session_start"],
      [1, "session_end"],
      [2, "restored"],
    ]);
    expect(event.seq).toBe(2);
    appendFileSync(record.path, '{"seq":3,"ty');
    let called = false;
    await expect(appendToIdleRecord(record.path, "restored", () => ((called = true), {}))).rejects.toThrow(RecordBusy);
    expect(called).toBe(false);
  } finally {
    if (saved === undefined) delete process.env.QM_HOME;
    else process.env.QM_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  }
});

test("matching hunks require explicit selection and cannot overwrite a later save", () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-matching-"));
  try {
    const path = join(dir, "x.txt");
    const before = lines(...ten(24));
    const first = before.replace("line 3\n", "three\n");
    const last = first.replace("line 20\n", "twenty\n");
    const current = last.replace("three\n", "developer\n");
    writeFileSync(path, current);
    const changes = [change("a", "x.txt", before, first), change("b", "x.txt", first, last)];
    const plan = planRestore(changes, readIn(dir), blobs(before, first, last));
    expect(only(plan)).toMatchObject({ result: "conflict", partial: { content: current.replace("twenty\n", "line 20\n") } });
    expect(applyRestore(plan, dir)[0]?.result).toBe("conflict");
    expect(readFileSync(path, "utf8")).toBe(current);
    expect(() => selectPartial(plan, ["other.txt"])).toThrow();
    const selected = selectPartial(plan, ["x.txt"]);
    expect(only(plan).result).toBe("conflict");
    appendFileSync(path, "later save\n");
    expect(applyRestore(selected, dir)[0]?.result).toBe("changed");
    expect(readFileSync(path, "utf8")).toBe(current + "later save\n");
    const separate = [change("a", "x.txt", before, first), change("b", "x.txt", first + "extra\n", last)];
    expect(only(planRestore(separate, folder({"x.txt": current}), blobs(before, first, first + "extra\n", last)))).not.toHaveProperty("partial");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a diverged duplicate never redirects rollback to the surviving copy", () => {
  const block = (value: string) => lines("a", "b", "c", value, "d", "e", "f");
  const before = block("old") + block("new");
  const after = block("new").repeat(2);
  const plan = (now: string) => only(planRestore([change("call", "a", before, after)], folder({ a: now }), blobs(before, after)));
  expect(plan(after)).toMatchObject({ result: "applied", content: before });
  for (const now of [block("developer") + block("new"), "preface\n" + after]) {
    expect(plan(now).result).toBe("conflict");
    expect(plan(now)).not.toHaveProperty("partial");
  }
});

test("restore avoids lossy text conversion and ambiguous matching blocks", () => {
  const before = lines(...ten(24));
  const after = before.replace("line 3\n", "three\n").replace("line 20\n", "twenty\n");
  const changes = [change("edit", "a", before, after)];
  const current = after.replace("three\n", "developer\n") + after.split("\n").slice(15).join("\n");
  expect(only(planRestore(changes, folder({ a: current }), blobs(before, after)))).not.toHaveProperty("partial");
  expect(only(planRestore(changes, () => Buffer.from([255]), blobs(before, after))).result).toBe("skipped");
});

test("billing segments do not split one restore turn in legacy or current records", () => {
  for (const legacy of [true, false]) {
    const turn = changeTurns();
    const feed = (type: string, fields: Record<string, unknown>) => turn({ seq: 0, time: "", type, ...fields });
    expect(feed("file_changed", { toolCallId: "one" })?.turn).toBe(1);
    feed("turn_usage", { turn: 1, ...(legacy ? {} : { logicalTurn: 1, partialTurn: true }) });
    feed("model_changed", { reason: { kind: "fallback" } });
    expect(feed("file_changed", { toolCallId: "two" })?.turn).toBe(1);
    feed("turn_usage", { turn: 2, ...(legacy ? {} : { logicalTurn: 1 }) });
    expect(feed("file_changed", { toolCallId: "three" })?.turn).toBe(2);
  }
});
