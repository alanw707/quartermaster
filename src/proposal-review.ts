import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { localDay, memoryFilesIn, parseMemory, projectMemoryDir, readMemoryFile, userMemoryDir, withFrontmatter } from "./memory/files.ts";
import { fileKey, memoryFiles } from "./memory/provenance.ts";
import type { Proposal } from "./proposal-types.ts";
import { sha256 } from "./requests.ts";

export function canVerify(proposal: Proposal): boolean {
  return ["memory_add", "memory_update", "memory_supersede"].includes(proposal.kind);
}

/** Reading a proposal must not let an edited reference probe arbitrary files. */
function matches(path: string, hash: string | undefined, cwd: string): boolean {
  if (!hash) return false;
  try {
    const real = realpathSync(path);
    const rel = relative(realpathSync(cwd), real);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`) || !statSync(real).isFile()) return false;
    return sha256(readFileSync(real)) === hash;
  } catch { return false; }
}

/** A review is a snapshot, not an authorization. Recompute synchronously at decision time. */
export function reviewMemory(proposal: Proposal, cwd: string, edited?: string) {
  const path = proposal.target;
  const project = projectMemoryDir(cwd);
  const user = userMemoryDir();
  const layer = fileKey(dirname(path)) === fileKey(project) ? "project" : "user";
  const where = { path, layer } as const;
  const text = edited ?? proposal.after;
  const today = localDay();
  const original = parseMemory(proposal.after, where);
  const input = parseMemory(text, where);
  if ("problem" in input || "problem" in original || (layer === "user" && fileKey(dirname(path)) !== fileKey(user))) {
    return { issues: ["Check the memory text and destination."], files: [], layer, token: undefined };
  }
  const final = withFrontmatter(text, { approved: today, verified: today });
  const parsed = parseMemory(final, where);
  if ("problem" in parsed) return { issues: [parsed.problem], files: [], layer, token: undefined };
  const note = parsed.memory;
  const issues: string[] = [];
  const previous = proposal.before && parseMemory(proposal.before, where);
  if (previous && ("problem" in previous || previous.memory.retired || previous.memory.supersededBy)) {
    issues.push("The original memory is no longer active or readable.");
  }
  if (note.retired || note.supersededBy) issues.push("This memory is no longer active.");
  if (note.expires && note.expires < today) issues.push("This memory has expired.");
  if (note.conflict) issues.push("Resolve the conflict in Memory first.");
  if (JSON.stringify(note.files) !== JSON.stringify(original.memory.files) || JSON.stringify(note.source) !== JSON.stringify(original.memory.source)) {
    issues.push("Source or file references changed. Review them in Memory after acceptance.");
  }
  const files = memoryFiles(original.memory).map(({ path, absolute, hash }) => ({ path, matches: matches(absolute, hash, cwd) }));
  if (files.some(file => !file.matches)) issues.push("File evidence changed, is missing or is outside this project.");
  try {
    for (const [dir, scope] of [[project, "project"], [user, "user"]] as const) {
      for (const file of memoryFilesIn(dir, true)) {
        const read = readMemoryFile(file.path, scope);
        if ("problem" in read) continue;
        const other = read.memory;
        if (other.retired || other.supersededBy || !other.conflict) continue;
        // Incoming conflicts are ID-based across layers, as in memoryFlags. The original itself is path-based.
        const predecessor = proposal.supersedes;
        const replacesConflict = predecessor && (fileKey(other.path) === fileKey(predecessor.path) || other.conflict.with === predecessor.id);
        if (other.conflict.with === note.id || fileKey(other.path) === fileKey(path) || replacesConflict) {
          issues.push(`Resolve the conflict on ${other.id} in Memory first.`);
        }
      }
    }
  } catch { issues.push("Could not check for conflicting memories."); }
  const review = { layer, files, expires: note.expires, issues };
  return { ...review, token: issues.length ? undefined : sha256(JSON.stringify([proposal, cwd, text, final, review])) };
}
