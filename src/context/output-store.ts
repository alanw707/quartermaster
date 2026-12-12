import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "../paths.ts";

/**
 * The Output Store (milestone seven): every tool result's full text, kept
 * outside the record and outside the prompt, so a preview rule can show the
 * model less while nothing is lost. The developer, the model (through its
 * path) and a replay (by its SHA-256) can all get the whole of it back.
 *
 * A small interface so another store can replace the file-backed one later;
 * the rules only ever see what `put` returns.
 */
export type Stored = {
  /** SHA-256 of the UTF-8 text, hex: the output's name, recorded in `details.shown`. */
  sha256: string;
  chars: number;
  /** Where the model and the developer can read it. */
  path: string;
};

export interface OutputStore {
  /** Keep `text`, once: the same text is stored once per session. */
  put(text: string): Stored;
  /** The text stored under `sha256`, or undefined when it is not here (a record from before the store). */
  get(sha256: string): string | undefined;
  /** Where the text stored under `sha256` is (or would be) kept, without writing anything: for a replay. */
  pathOf(sha256: string): string;
}

/** A session's outputs folder: `<sessionsDir>/<sessionId>.outputs/`, beside its record. */
export function outputsDir(sessionId: string): string {
  return join(sessionsDir(), `${sessionId}.outputs`);
}

export const sha256Of = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** The store as files, `<dir>/<sha256>.txt`, each written once and never changed. */
export class FileOutputStore implements OutputStore {
  constructor(readonly dir: string) {}

  put(text: string): Stored {
    const sha256 = sha256Of(text);
    const path = this.pathOf(sha256);
    if (!existsSync(path)) {
      mkdirSync(this.dir, { recursive: true });
      // Written whole under another name, then renamed: a reader never sees half an output.
      const part = `${path}.${process.pid}.part`;
      writeFileSync(part, text, "utf8");
      renameSync(part, path);
    }
    return { sha256, chars: text.length, path };
  }

  get(sha256: string): string | undefined {
    if (!/^[0-9a-f]{64}$/.test(sha256)) return undefined;
    const path = this.pathOf(sha256);
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  }

  pathOf(sha256: string): string {
    return join(this.dir, `${sha256}.txt`);
  }
}
