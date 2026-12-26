import { expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, truncateSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, serve } from "./harness.ts";
import { recoverRestore, restoreStatus, trashRecovery } from "../src/serve/restore-trash.ts";
import { emptyTrash } from "../src/serve/empty-trash.ts";
import { worktreeUsage } from "../src/serve/worktree-usage.ts";
import { storageInventory } from "../src/serve/storage.ts";

function fixture() {
  const box = sandbox();
  const trash = join(box.home, "trash", "sessions"), live = join(box.home, "sessions");
  for (const path of [trash, live]) mkdirSync(path, { recursive: true });
  function record(id: string, link = {}, dir = trash, interrupted = false) {
    const events = [{ type: "session_start", sessionId: id, cwd: join(box.work, "offline") },
      ...(Object.keys(link).length ? [{ type: "started_from", ...link }] : []),
      { type: "check_run", name: "evidence" }, ...(interrupted ? [] : [{ type: "session_end" }])];
    const original = events.map((e, seq) => JSON.stringify({ ...e, seq, time: new Date().toISOString() })).join("\n") + "\n";
    writeFileSync(join(dir, id + ".jsonl"), original);
    return original;
  }
  return { box, trash, live, record, recover: (revision?: string) => trashRecovery(box.home, "chief", revision) };
}

test("worktree measurement ranks build directories without crossing junctions or modifying files", async () => {
  const { box, trash } = fixture();
  try {
    const root = join(box.home, "worktrees"), big = join(root, "large");
    mkdirSync(join(big, "target", "dist"), { recursive: true });
    writeFileSync(join(big, "target", "dist", "build"), "123456");
    writeFileSync(join(big, "source"), "abc");
    mkdirSync(join(root, "small"));
    symlinkSync(trash, join(big, "external"), "junction");
    writeFileSync(join(trash, "secret"), "not counted");
    const before = readdirSync(root);
    expect(worktreeUsage(box.home)).toMatchObject({ bytes: 9, generated: 6, unknown: 1, rows: [{name:"large",bytes:9,generated:6,unknown:1},{name:"small",bytes:0,generated:0,unknown:0}] });
    expect(readdirSync(root)).toEqual(before);
  } finally { box.cleanup(); }
});

test("restore reviews a chain through a live Handoff, refuses conflicts and stale revisions, preserves an interrupted worker", async () => {
  const { box, live, trash, record, recover } = fixture();
  try {
    const chief = record("chief"), kept = record("kept", { sessionId: "chief" }, live);
    const worker = record("worker", { kind: "brief", chief: "kept" }, trash, true);
    record("unrelated");
    // Relationship discovery only needs the header of an unrelated archive.
    truncateSync(join(trash, "unrelated.jsonl"), 260 * 1024 * 1024);
    mkdirSync(join(trash, "worker.outputs"));
    writeFileSync(join(trash, "worker.outputs", "proof"), "proof");
    writeFileSync(join(trash, "chief.draft.txt"), "draft");
    const before = await storageInventory(box.home);
    expect(before.sessions.find(s => s.id === "chief")?.draft).toBe(5);
    expect(before.sessions.find(s => s.id === "worker")?.outputs).toBe(5);
    const review = recover();
    if (!("preview" in review) || !review.preview) throw Error(JSON.stringify(review));
    expect(review.preview).toMatchObject({ ids: ["chief", "worker"], retained: ["kept"], workers: 1, interrupted: 1, drafts: 1, outputs: 1 });
    expect(readdirSync(live)).toEqual(["kept.jsonl"]);
    const { revision } = review.preview;
    for (const suffix of [".jsonl", ".outputs", ".draft.txt"]) {
      const conflict = join(live, "worker" + suffix);
      writeFileSync(conflict, "mine");
      expect(recover(revision)).toHaveProperty("problem");
      expect(readFileSync(conflict, "utf8")).toBe("mine");
      expect(existsSync(join(live, "chief.jsonl"))).toBe(false);
      rmSync(conflict);
    }
    writeFileSync(join(trash, "chief.draft.txt"), "changed draft");
    expect(recover(revision)).toHaveProperty("problem");
    const updated = recover();
    if (!("preview" in updated) || !updated.preview) throw Error(JSON.stringify(updated));
    let writes = 0;
    const failed = trashRecovery(box.home, "chief", updated.preview.revision, (source, dest) => {
      if (++writes === 4) throw Error("simulated failure after publishing first record");
      linkSync(source, dest);
    });
    expect(writes).toBe(4);
    expect(failed).toHaveProperty("problem");
    expect(readdirSync(live)).toEqual(["kept.jsonl"]);
    expect(readFileSync(join(trash, "chief.jsonl"), "utf8")).toBe(chief);
    expect(recover(updated.preview.revision)).toEqual({ restored: 2, remaining: 0 });
    expect(readFileSync(join(live, "chief.jsonl"), "utf8")).toBe(chief);
    expect(readFileSync(join(live, "worker.jsonl"), "utf8")).toBe(worker);
    expect(readFileSync(join(live, "kept.jsonl"), "utf8")).toBe(kept);
    expect(readFileSync(join(live, "chief.draft.txt"), "utf8")).toBe("changed draft");
    expect(readFileSync(join(live, "worker.outputs", "proof"), "utf8")).toBe("proof");
    expect(readdirSync(trash)).toEqual(["unrelated.jsonl"]);
  } finally { box.cleanup(); }
});

test("large linked selections restore as a unit, including 142 workers", () => {
  const { box, record, recover, live, trash } = fixture();
  try {
    record("chief");
    for (let i = 0; i < 142; i++) record(`worker-${i}`, {kind:"brief", chief:"chief"});
    const plan = recover();
    if (!("preview" in plan) || !plan.preview) throw Error(JSON.stringify(plan));
    expect(plan.preview.workers).toBe(142);
    expect(recover(plan.preview.revision)).toEqual({restored:143, remaining:0});
    expect(readdirSync(live)).toHaveLength(143);
    expect(readdirSync(trash)).toHaveLength(0);
  } finally { box.cleanup(); }
}, 30000);

test("missing ancestors and damaged history fail closed; read-only preview never opens the offline project", async () => {
  const { box, live, trash, record, recover } = fixture();
  try {
    record("chief", { sessionId: "missing" });
    writeFileSync(join(trash, "bad.jsonl"), "{");
    const result = recover();
    if (!("preview" in result) || !result.preview) throw Error(JSON.stringify(result));
    expect(result.preview).toMatchObject({ unknown: 1, missing: ["missing"] });
    expect(recover(result.preview.revision)).toHaveProperty("problem");
    expect(readdirSync(live)).toEqual([]);
    expect(existsSync(join(box.work, "offline"))).toBe(false);
    const core = await serve(box);
    try {
      const res = await core.api("/api/maintenance/restore", { method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({id:"../escape"}) });
      expect(res.status).toBe(400);
    } finally { await core.stop(); }
  } finally { box.cleanup(); }
});

test("interrupted linked restore reports locks and staging without clearing either", () => {
  const { box, live, record, recover } = fixture();
  try {
    record("chief");
    record("worker", { kind: "brief", chief: "chief" });
    const lock = join(box.home, "restore-trash.lock"), draft = join(live, "worker.draft.txt.lock");
    const stage = join(live, ".restore-ABC123");
    mkdirSync(stage);
    writeFileSync(lock, "owner");
    writeFileSync(draft, "writer");
    expect(recover()).toMatchObject({ preview: { blocked: true, locked: true, stages: [".restore-ABC123"], draftLocks: ["worker"] } });
    expect(readFileSync(lock, "utf8")).toBe("owner");
    expect(readFileSync(draft, "utf8")).toBe("writer");
    rmSync(lock); rmSync(draft);
    const result = recover();
    if (!("preview" in result) || !result.preview) throw Error(JSON.stringify(result));
    const plan = result.preview;
    expect(recover(plan.revision)).toMatchObject({ restored: 2 });
    expect(existsSync(stage)).toBe(true);
  } finally { box.cleanup(); }
});

test("a process exit during linked publication leaves the originals intact and blocks unsafe replay", () => {
  const { box, live, trash, record, recover } = fixture();
  try {
    const chief = record("chief"), worker = record("worker", { kind: "brief", chief: "chief" });
    const unrelated = record("other");
    writeFileSync(join(trash, "worker.draft.txt"), "draft");
    const result = Bun.spawnSync([process.execPath, "-e", `
      import { trashRecovery } from "./src/serve/restore-trash.ts";
      import { linkSync } from "node:fs";
      const home = process.env.QM_FIXTURE;
      const { preview } = trashRecovery(home, "chief");
      trashRecovery(home, "chief", preview.revision, (source, dest) => {
        linkSync(source, dest);
        if (dest.endsWith("chief.jsonl")) process.exit(73);
      });
    `], { env: { ...process.env, QM_FIXTURE: box.home } });
    expect(result.exitCode).toBe(73);
    expect(recover()).toMatchObject({ preview: { blocked: true, locked: true, ids: ["chief", "worker"], draftLocks: ["chief", "worker"] } });
    expect(readFileSync(join(live, "chief.jsonl"), "utf8")).toBe(chief);
    expect(readFileSync(join(trash, "chief.jsonl"), "utf8")).toBe(chief);
    expect(readFileSync(join(trash, "worker.jsonl"), "utf8")).toBe(worker);
    expect(readFileSync(join(trash, "worker.draft.txt"), "utf8")).toBe("draft");
    expect(readFileSync(join(trash, "other.jsonl"), "utf8")).toBe(unrelated);
  } finally { box.cleanup(); }
});

/** A lock as a qm that has since exited would have left it. */
function deadOwner() {
  const child = Bun.spawnSync([process.execPath, "-e", "console.log(process.pid)"]);
  return JSON.stringify({ pid: Number(child.stdout.toString().trim()), startedAt: Date.now() - 60_000 }) + "\n";
}

test("a restore stopped during publication is undone once its process is gone, then restores normally (#104)", () => {
  const { box, live, trash, record, recover } = fixture();
  try {
    const chief = record("chief"), worker = record("worker", { kind: "brief", chief: "chief" });
    writeFileSync(join(trash, "worker.draft.txt"), "draft");
    const result = Bun.spawnSync([process.execPath, "-e", `
      import { trashRecovery } from "./src/serve/restore-trash.ts";
      import { linkSync } from "node:fs";
      const home = process.env.QM_FIXTURE;
      const { preview } = trashRecovery(home, "chief");
      trashRecovery(home, "chief", preview.revision, (source, dest) => {
        linkSync(source, dest);
        if (dest.endsWith("chief.jsonl")) process.exit(73);
      });
    `], { env: { ...process.env, QM_FIXTURE: box.home } });
    expect(result.exitCode).toBe(73);
    expect(recover()).toMatchObject({ preview: { blocked: true, interruptedRestore: { phase: "publish", recoverable: true } } });
    // The child stopped after placing the draft and the chief: two copies to undo, the worker never placed.
    expect(recoverRestore(box.home)).toMatchObject({ phase: "publish", undone: 2, finished: 0, kept: 0 });
    // Back to before the restore: originals in Trash, no copies, locks, stage or journal left.
    expect(readdirSync(live)).toEqual([]);
    expect(readFileSync(join(trash, "chief.jsonl"), "utf8")).toBe(chief);
    expect(readFileSync(join(trash, "worker.jsonl"), "utf8")).toBe(worker);
    expect(readFileSync(join(trash, "worker.draft.txt"), "utf8")).toBe("draft");
    expect(existsSync(join(box.home, "restore-trash.lock"))).toBe(false);
    expect(existsSync(join(box.home, "restore-trash.journal"))).toBe(false);
    const again = recover();
    if (!("preview" in again) || !again.preview) throw Error(JSON.stringify(again));
    expect(again.preview.blocked).toBe(false);
    expect(recover(again.preview.revision)).toMatchObject({ restored: 2, remaining: 0 });
    expect(readFileSync(join(live, "chief.jsonl"), "utf8")).toBe(chief);
  } finally { box.cleanup(); }
});

test("a restore stopped while clearing Trash is finished, keeping a copy written to since and never a live owner's lock (#104)", () => {
  const { box, live, trash, record, recover } = fixture();
  try {
    const chief = record("chief"), worker = record("worker", { kind: "brief", chief: "chief" });
    // Every copy was placed and verified; the chief's original was already cleared from Trash when it stopped.
    writeFileSync(join(live, "chief.jsonl"), chief);
    writeFileSync(join(live, "worker.jsonl"), worker + "{\"type\":\"user_message\"}\n");
    rmSync(join(trash, "chief.jsonl"));
    writeFileSync(join(box.home, "restore-trash.journal"), JSON.stringify({ phase: "cleanup", stage: ".restore-gone1", ids: ["chief", "worker"], files: ["chief.jsonl", "worker.jsonl"], folders: [] }));
    // A lock held by a process that is alive (this one) is never taken.
    writeFileSync(join(box.home, "restore-trash.lock"), JSON.stringify({ pid: process.pid, startedAt: Date.now() - Math.round(process.uptime() * 1000) }) + "\n");
    // The chief is no longer in Trash, so the worker shows the interrupted restore.
    expect(trashRecovery(box.home, "worker")).toMatchObject({ preview: { blocked: true, interruptedRestore: { phase: "cleanup", recoverable: false } } });
    expect(recoverRestore(box.home)).toMatchObject({ problem: expect.stringContaining("still in use") });
    expect(existsSync(join(box.home, "restore-trash.lock"))).toBe(true);
    // An older qm's empty lock names no owner: it is never called gone either.
    writeFileSync(join(box.home, "restore-trash.lock"), "");
    expect(recoverRestore(box.home)).toMatchObject({ problem: expect.stringContaining("still in use") });
    writeFileSync(join(box.home, "restore-trash.lock"), deadOwner());
    expect(recoverRestore(box.home)).toMatchObject({ phase: "cleanup", undone: 0, finished: 0, kept: 1 });
    // The written-to copy and its original both stay; nothing was lost.
    expect(readFileSync(join(live, "chief.jsonl"), "utf8")).toBe(chief);
    expect(readFileSync(join(trash, "worker.jsonl"), "utf8")).toBe(worker);
    expect(existsSync(join(box.home, "restore-trash.journal"))).toBe(false);
  } finally { box.cleanup(); }
});

test("cleanup is finished for identical copies; restores and Empty Trash wait for an unsettled journal; running sessions block it (#104)", () => {
  const { box, live, trash, record } = fixture();
  try {
    const chief = record("chief"), worker = record("worker", { kind: "brief", chief: "chief" });
    record("other");
    const other = trashRecovery(box.home, "other");
    if (!("preview" in other) || !other.preview) throw Error(JSON.stringify(other));
    // Every copy placed and verified; the stop came before any original was cleared.
    writeFileSync(join(live, "chief.jsonl"), chief);
    writeFileSync(join(live, "worker.jsonl"), worker);
    const journal = join(box.home, "restore-trash.journal");
    writeFileSync(journal, JSON.stringify({ phase: "cleanup", stage: ".restore-done1", ids: ["chief", "worker"], files: ["chief.jsonl", "worker.jsonl"], folders: [] }));
    writeFileSync(join(box.home, "restore-trash.lock"), deadOwner());
    // A restore previewed earlier, of an unrelated session, must not run over it and erase its journal.
    rmSync(join(box.home, "restore-trash.lock"));
    expect(trashRecovery(box.home, "other", other.preview.revision)).toMatchObject({ problem: expect.stringContaining("stopped part way") });
    expect(existsSync(journal)).toBe(true);
    expect(existsSync(join(trash, "other.jsonl"))).toBe(true);
    // A session from the restore running again blocks settling it.
    writeFileSync(join(live, "chief.running"), JSON.stringify({ pid: process.pid, startedAt: Date.now() - Math.round(process.uptime() * 1000) }));
    expect(recoverRestore(box.home)).toMatchObject({ problem: expect.stringContaining("is running") });
    rmSync(join(live, "chief.running"));
    expect(recoverRestore(box.home)).toMatchObject({ phase: "cleanup", undone: 0, finished: 2, kept: 0 });
    expect(readFileSync(join(live, "chief.jsonl"), "utf8")).toBe(chief);
    expect(existsSync(join(trash, "chief.jsonl"))).toBe(false);
    expect(existsSync(join(trash, "worker.jsonl"))).toBe(false);
  } finally { box.cleanup(); }
});

test("a journal that names a path outside its folders is refused as damaged, and moves nothing (#104)", () => {
  const { box, live, trash, record } = fixture();
  try {
    record("chief");
    writeFileSync(join(live, "chief.jsonl"), readFileSync(join(trash, "chief.jsonl")));
    const journal = join(box.home, "restore-trash.journal");
    for (const bad of [{ files: ["../config.json"] }, { files: ["chief.outputs/.."] }, { stage: "../trash" }, { ids: ["../x"] }, { phase: "later" }]) {
      writeFileSync(journal, JSON.stringify({ phase: "publish", stage: ".restore-x1", ids: ["chief"], files: ["chief.jsonl"], folders: [], ...bad }));
      expect(recoverRestore(box.home)).toMatchObject({ problem: expect.stringContaining("damaged") });
      expect(trashRecovery(box.home, "chief")).toMatchObject({ preview: { blocked: true, interruptedRestore: { recoverable: false } } });
    }
    expect(existsSync(join(live, "chief.jsonl"))).toBe(true);
    expect(existsSync(join(trash, "chief.jsonl"))).toBe(true);
  } finally { box.cleanup(); }
});

test("a restore stopped while still checking its selection leaves a journal, and settling it only clears its locks (#104)", () => {
  const { box, live, trash, record, recover } = fixture();
  try {
    const chief = record("chief");
    writeFileSync(join(box.home, "restore-trash.journal"), JSON.stringify({ phase: "prepare", stage: "", ids: ["chief"], files: [], folders: [] }));
    // While its owner lives, it is a restore in progress: never offered to settle, and Trash waits for it.
    writeFileSync(join(box.home, "restore-trash.lock"), JSON.stringify({ pid: process.pid, startedAt: Date.now() - Math.round(process.uptime() * 1000) }));
    expect(restoreStatus(box.home)).toEqual({ phase: "prepare", recoverable: false });
    expect(emptyTrash(box.home)).toMatchObject({ problem: expect.stringContaining("stopped part way") });
    writeFileSync(join(box.home, "restore-trash.lock"), deadOwner());
    writeFileSync(join(live, "chief.draft.txt.lock"), deadOwner());
    // Every lock it left is now provably abandoned.
    expect(restoreStatus(box.home)).toEqual({ phase: "prepare", recoverable: true });
    expect(recover()).toMatchObject({ preview: { blocked: true, interruptedRestore: { phase: "prepare", recoverable: true } } });
    expect(recoverRestore(box.home)).toMatchObject({ phase: "prepare", undone: 0, finished: 0, kept: 0 });
    expect(readdirSync(live)).toEqual([]);
    expect(readFileSync(join(trash, "chief.jsonl"), "utf8")).toBe(chief);
    const again = recover();
    if (!("preview" in again) || !again.preview) throw Error(JSON.stringify(again));
    expect(again.preview.blocked).toBe(false);
    expect(recover(again.preview.revision)).toMatchObject({ restored: 1, remaining: 0 });
  } finally { box.cleanup(); }
});

test("a trashed session is listed by its first message, and by its ID alone when it has none", async () => {
  const { box, trash, record } = fixture();
  try {
    record("named");
    record("silent");
    writeFileSync(join(trash, "named.jsonl"), JSON.stringify({ type: "user_message", typed: "write one file" }) + "\n", { flag: "a" });
    const rows = (await storageInventory(box.home)).sessions;
    expect(rows.find(row => row.id === "named")?.title).toBe("write one file");
    expect(rows.find(row => row.id === "silent")?.title).toBeUndefined();
  } finally { box.cleanup(); }
});

test("a trashed session with large requests is still named, and a trashed worker by its job", async () => {
  const { box, trash } = fixture();
  try {
    const write = (id: string, events: object[]) => writeFileSync(join(trash, id + ".jsonl"), events.map(e => JSON.stringify(e)).join("\n") + "\n");
    const request = { type: "request", body: "x".repeat(2 * 1024 * 1024) };
    write("large", [{ type: "session_start" }, { type: "user_message", typed: "fix the menu" }, request]);
    write("helper", [{ type: "session_start" }, { type: "started_from", kind: "brief", chief: "large", text: "# Worker\n\n## Brief\nread the footer" }, { type: "user_message", typed: "You are a worker." }]);
    writeFileSync(join(trash, "torn.jsonl"), JSON.stringify({ type: "user_message", typed: "cut off by a crash" }));
    const rows = (await storageInventory(box.home)).sessions;
    expect(rows.find(row => row.id === "large")?.title).toBe("fix the menu");
    expect(rows.find(row => row.id === "helper")?.title).toBe("read the footer");
    expect(rows.find(row => row.id === "torn")?.title).toBe("cut off by a crash");
  } finally { box.cleanup(); }
});

test("trashed sessions of one name carry their latest message, project and time", async () => {
  const { box, trash } = fixture();
  try {
    const write = (id: string, ...asks: string[]) => writeFileSync(join(trash, id + ".jsonl"),
      [{ type: "session_start", cwd: "C:\\work\\site" }, ...asks.map(typed => ({ type: "user_message", typed }))].map(e => JSON.stringify(e)).join("\n") + "\n");
    write("a", "continue", "the menu still overlaps");
    write("b", "continue", "why is startup slow?");
    write("c", "fix the footer", "now the header");
    for (const id of ["w1", "w2"]) writeFileSync(join(trash, id + ".jsonl"), [{ type: "started_from", kind: "brief", chief: "a", text: "## Brief\nrun the tests" }, { type: "user_message", typed: "You are a worker." }].map(e => JSON.stringify(e)).join("\n") + "\n");
    const row = new Map((await storageInventory(box.home)).sessions.map(r => [r.id, r]));
    expect(row.get("a")).toMatchObject({ title: "continue", latest: "the menu still overlaps", cwd: "C:\\work\\site", active: expect.any(String) });
    expect(row.get("b")?.latest).toBe("why is startup slow?");
    expect(row.get("c")?.latest).toBeUndefined();
    expect(row.get("w1")).toMatchObject({ title: "run the tests" });
    expect(row.get("w1")?.latest).toBeUndefined();
  } finally { box.cleanup(); }
});
