import { expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, truncateSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, serve } from "./harness.ts";
import { trashRecovery } from "../src/serve/restore-trash.ts";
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
