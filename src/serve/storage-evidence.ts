import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { blobReferences } from "../checkpoints/gc.ts";
import { MAX_STORED_BYTES, sha256 } from "../checkpoints/store.ts";
import type { SessionEvent } from "../record.ts";

/** Derive a candidate store key lexically. Never stat a project path from a record.
 * Aliases and offline project roots can therefore produce unknowns, not false assurances. */
export function evidence(home: string, dir: string, id: string, events: SessionEvent[]) {
  let unknown = 0, missingCheckpoints = 0, missingOutputs = 0;
  const cwd = events.find(e => e.type === "session_start")?.cwd;
  const git = events.find(e => e.type === "workspace")?.git as { worktreeOf?: unknown; root?: unknown } | undefined;
  const folder = git?.worktreeOf ?? git?.root ?? cwd;
  const project = typeof folder === "string" && isAbsolute(folder) ? resolve(folder) : undefined;
  const key = project && sha256(process.platform === "win32" ? project.toLowerCase() : project);
  let budget = 64 * 1024 * 1024;
  // A command still outstanding when the session stopped names a manifest of before-images that
  // may be the only copies (#103). Read it from this project's store; anything unverifiable is unknown.
  // A manifest is read once: its own hash is then settled below without a second read or charge.
  const manifests = new Map<string, true | false | "missing">();
  /** Files a manifest lists as never stored (binary or too large): no blob was ever meant to exist for them. */
  const unstored = new Set<string>();
  const manifest = (hash: string) => {
    try {
      if (!key) throw Error("unverifiable");
      const file = join(home, "checkpoints", key, "blobs", hash);
      const info = lstatSync(file);
      if (!info.isFile() || info.size > MAX_STORED_BYTES || (budget -= info.size) < 0) throw Error("unverifiable");
      const text = readFileSync(file, "utf8");
      const files = sha256(text) === hash ? JSON.parse(text)?.files : undefined;
      if (!Array.isArray(files)) throw Error("unverifiable");
      for (const entry of files) if (Array.isArray(entry) && entry[1]?.stored === false && typeof entry[1].sha256 === "string") unstored.add(entry[1].sha256);
      manifests.set(hash, true);
      return text;
    } catch (error) {
      manifests.set(hash, (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : false);
      return undefined;
    }
  };
  let refs: Set<string>;
  try { refs = blobReferences(events, manifest); }
  catch { unknown++; refs = blobReferences(events); }
  // Drop a never-stored file unless something else in the record names the same content.
  const named = blobReferences(events);
  for (const hash of unstored) if (!named.has(hash)) refs.delete(hash);
  function verify(root: string, parts: string[], name: string, hash: string) {
    try {
      for (const part of parts) {
        root = join(root, part);
        if (!lstatSync(root).isDirectory()) return false;
      }
      const file = join(root, name);
      const info = lstatSync(file);
      if (!info.isFile() || info.size > MAX_STORED_BYTES || (budget -= info.size) < 0) return false;
      return sha256(readFileSync(file)) === hash;
    } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : false; }
  }
  for (const hash of refs) {
    const result = manifests.has(hash) ? manifests.get(hash) : key && verify(home, ["checkpoints", key, "blobs"], hash, hash);
    if (result !== true) unknown++;
    if (result === "missing") missingCheckpoints++;
  }
  const outputs = new Set<string>();
  for (const e of events) {
    if (e.type !== "tool_result") continue;
    const hash = (e.message as { details?: { shown?: { sha256?: unknown } } })?.details?.shown?.sha256;
    if (typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)) outputs.add(hash);
  }
  for (const hash of outputs) {
    const result = verify(dir, [id + ".outputs"], hash + ".txt", hash);
    if (result !== true) unknown++;
    if (result === "missing") missingOutputs++;
  }
  return { refs, unknown, missingCheckpoints, missingOutputs };
}

/** A cheap snapshot of the selected bundle, not the changing contents of other sessions. */
export function selectionRevision(home: string, ids: string[]) {
  const hash = createHash("sha256");
  const dir = join(home, "sessions");
  if (!lstatSync(dir).isDirectory()) throw Error("Invalid sessions folder");
  function observe(name: string) {
    const info = lstatSync(join(dir, name), { bigint: true, throwIfNoEntry: false });
    hash.update(JSON.stringify([name, String(info?.ino), String(info?.size), String(info?.mtimeNs), String(info?.ctimeNs)]));
    return info;
  }
  for (const id of [...new Set(ids)].sort()) {
    if (!/^[a-z0-9_-]+$/i.test(id)) throw Error("Invalid session");
    observe(id + ".jsonl");
    observe(id + ".draft.txt");
    const outputs = id + ".outputs";
    if (observe(outputs)?.isDirectory()) {
      for (const name of readdirSync(join(dir, outputs)).sort()) observe(join(outputs, name));
    }
  }
  return hash.digest("hex");
}
