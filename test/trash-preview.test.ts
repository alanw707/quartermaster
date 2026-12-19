import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trashPreview } from "../src/serve/trash-preview.ts";

test("storage preview counts shared hashes across Trash, ignores unrelated assets and flags unreadable records", () => {
  const home = mkdtempSync(join(tmpdir(), "qm-impact-"));
  try {
    const live = join(home, "sessions"), trash = join(home, "trash", "sessions");
    mkdirSync(live);
    mkdirSync(trash, { recursive: true });
    const hash = "a".repeat(64);
    const record = (sessionId: string) => [
      { type: "session_start", sessionId, cwd: "offline" },
      { type: "file_changed", before: hash, after: sessionId === "chosen" ? "b".repeat(64) : hash },
      { type: "check_run" },
    ].map(row => JSON.stringify(row)).join("\n");
    writeFileSync(join(live, "chosen.jsonl"), record("chosen"));
    writeFileSync(join(trash, "other.jsonl"), record("other"));
    writeFileSync(join(trash, "other.draft.txt"), "not selected");
    writeFileSync(join(live, "unknown.jsonl"), "{");
    const before = readdirSync(home, { recursive: true });
    expect(trashPreview(home, ["chosen"])).toMatchObject({ records: 1, checks: 1, drafts: 0, shared: 1, checkpoints: 2, bytes: record("chosen").length });
    expect(trashPreview(home, ["chosen"]).unknown).toBeGreaterThan(0);
    expect(readdirSync(home, { recursive: true })).toEqual(before);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("missing checkpoint and output paths remain unknown, distinct from unreadable evidence", () => {
  const home = mkdtempSync(join(tmpdir(), "qm-missing-"));
  try {
    const live = join(home, "sessions");
    mkdirSync(live);
    const hash = "a".repeat(64);
    writeFileSync(join(live, "chosen.jsonl"), [
      { type: "session_start", sessionId: "chosen", cwd: join(home, "offline") },
      { type: "file_changed", before: hash, after: hash },
      { type: "tool_result", message: { details: { shown: { sha256: hash } } } },
    ].map(row => JSON.stringify(row)).join("\n") + "\n");
    expect(trashPreview(home, ["chosen"])).toMatchObject({ unknown: 2, missingCheckpoints: 1, missingOutputs: 1 });
    mkdirSync(join(live, "chosen.outputs"));
    writeFileSync(join(live, "chosen.outputs", hash + ".txt"), "corrupt");
    expect(trashPreview(home, ["chosen"])).toMatchObject({ unknown: 2, missingCheckpoints: 1, missingOutputs: 0 });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("an interrupted session's outstanding command keeps its before-images in the preview, read-only", () => {
  const home = mkdtempSync(join(tmpdir(), "qm-interrupted-"));
  try {
    const live = join(home, "sessions"), project = join(home, "project");
    mkdirSync(live);
    const before = createHash("sha256").update("draft").digest("hex");
    const manifest = JSON.stringify({ cwd: project, head: null, branch: null, files: [["notes.md", { sha256: before, size: 5 }]] });
    const manifestHash = createHash("sha256").update(manifest).digest("hex");
    const blobs = join(home, "checkpoints", createHash("sha256").update(process.platform === "win32" ? project.toLowerCase() : project).digest("hex"), "blobs");
    mkdirSync(blobs, { recursive: true });
    writeFileSync(join(blobs, manifestHash), manifest);
    writeFileSync(join(blobs, before), "draft");
    // No tool_result for the command and no session_end: the session stopped mid-command.
    writeFileSync(join(live, "chosen.jsonl"), [
      { type: "session_start", sessionId: "chosen", cwd: project },
      { type: "shell_checkpoint", toolCallId: "call-1", manifest: manifestHash },
    ].map(row => JSON.stringify(row)).join("\n") + "\n");
    // A cleanly ended session beside it is not interrupted.
    writeFileSync(join(live, "ended.jsonl"), [
      { type: "session_start", sessionId: "ended", cwd: project },
      { type: "session_end", reason: "user_exit" },
    ].map(row => JSON.stringify(row)).join("\n") + "\n");
    const files = readdirSync(home, { recursive: true });
    expect(trashPreview(home, ["chosen", "ended"])).toMatchObject({ records: 2, interrupted: 1, checkpoints: 2, unknown: 0 });
    // Without its manifest the before-images cannot be listed: unknown, never safe.
    rmSync(join(blobs, manifestHash));
    expect(trashPreview(home, ["chosen"])).toMatchObject({ interrupted: 1, missingCheckpoints: 1 });
    expect(trashPreview(home, ["chosen"]).unknown).toBeGreaterThan(0);
    expect(readdirSync(home, { recursive: true }).length).toBe(files.length - 1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
