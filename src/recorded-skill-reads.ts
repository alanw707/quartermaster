import { posix, win32 } from "node:path";
import { readSkillName, SKILL_FILE } from "./skills.ts";
import type { SessionEvent } from "./record.ts";

/** Match against the catalogue in effect when the call was recorded, not today's files. */
export class RecordedSkillReads {
  private cwd = "";
  private paths = new Map<string, string>();
  private names = new Set<string>();

  private key(path: string) {
    if (/^(?:[a-z]:[\\/]|\\\\)/i.test(this.cwd || path)) return win32.resolve(this.cwd, path).toLowerCase();
    return posix.resolve(this.cwd, path);
  }

  update(event: SessionEvent) {
    if (event.type !== "session_start" && event.type !== "skills_refreshed") return;
    if (typeof event.cwd === "string") this.cwd = event.cwd;
    this.paths.clear();
    this.names.clear();
    if (!Array.isArray(event.skills)) return;
    for (const skill of event.skills) {
      if (!skill || skill.commandOnly || typeof skill.name !== "string" || typeof skill.path !== "string") continue;
      this.paths.set(this.key(skill.path), skill.name);
      this.names.add(skill.name);
    }
  }

  get(path: string) {
    const alias = readSkillName(path);
    if (alias) return alias.file === SKILL_FILE && this.names.has(alias.name) ? alias.name : undefined;
    if (!this.cwd && !posix.isAbsolute(path) && !win32.isAbsolute(path)) return;
    return this.paths.get(this.key(path));
  }
}
