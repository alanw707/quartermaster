import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { qmHome } from "../paths.ts";
import { sha256 } from "../requests.ts";
import { localDay, type Memory } from "./files.ts";
import { fileKey, marksOf, type MemoryFlags } from "./provenance.ts";

// Project Markdown cannot attest to its own verification. One local receipt per
// path; never persist a second copy of the note or its referenced files.
function receipt(path: string, home: string) {
  return join(home, "memory-integrity", sha256(fileKey(path)).slice("sha256:".length) + ".sha256");
}

export function recordVerification(path: string, hash: string, home = qmHome()) {
  const target = receipt(path, home);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, hash + "\n");
  renameSync(tmp, target);
}

type Note = Pick<Memory, "path" | "hash" | "verified" | "files" | "expires" | "supersededBy" | "retired">;

/** Reasons to withhold this revision from automatic use. Explicit reads remain possible. */
export function integrityIssues(note: Note, flags: MemoryFlags | undefined, now: Date, home = qmHome()): string[] {
  if (!flags) return ["provenance unavailable"];
  const issues = marksOf(flags);
  if (note.retired) issues.push("retired");
  if (note.supersededBy) issues.push("superseded");
  if (note.expires && note.expires < localDay(now)) issues.push("expired");
  if (note.files.some(f => !f.hash)) issues.push("missing file evidence");
  let verified = false;
  try {
    verified = !!note.verified && note.verified <= localDay(now) && readFileSync(receipt(note.path, home), "utf8").trim() === note.hash;
  } catch { /* Missing or unreadable evidence never grants trust. */ }
  if (!verified) issues.push("needs local verification");
  return issues;
}
