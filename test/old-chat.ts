import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Sandbox } from "./harness.ts";

/** A chat-only session as 0.5.27 recorded it: new ones are no longer made, and old ones still open and continue. */
export const OLD_CHAT = "20261221-194323-534cf3";
export function addOldChat(box: Sandbox): void {
  const text = readFileSync(join(import.meta.dir, "fixtures", "chat-only-session.jsonl"), "utf8");
  mkdirSync(join(box.home, "sessions"), { recursive: true });
  mkdirSync(join(box.home, "chat"), { recursive: true });
  writeFileSync(join(box.home, "sessions", `${OLD_CHAT}.jsonl`), text.replace("{{QM_HOME}}", () => JSON.stringify(box.home).slice(1, -1)));
}
