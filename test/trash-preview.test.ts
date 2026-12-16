import { expect, test } from "bun:test";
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
