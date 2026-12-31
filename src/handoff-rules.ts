import { textOf } from "./message-text.ts";
import { isHandoffRequest, type SessionEvent } from "./record.ts";
import { BUILTIN_PROMPTS, fillPlaceholders, normalizeText } from "./prompts.ts";
import { asOp } from "./tools/file-op.ts";

/** The tools whose successful calls count as files written or edited. */
const WRITING_TOOLS = new Set(["write", "edit"]);

/**
 * A Handoff built from a record by fixed rules, in the drafting instruction's
 * sections: Goal is the first message the developer wrote (in a session
 * started from a Handoff, that Handoff's Goal); Done so far the model's last
 * whole reply; Files involved each file a `write` or `edit` call changed,
 * once, in the order first touched. Drafting turns count for none of them. Decisions
 * made, Next steps and Open questions are left empty for the developer to
 * fill. The built-in template labels reports separately from successful calls.
 *
 * The text is `template` (the session's `HANDOFF-RULES.md`; the built-in one
 * by default) with `{{goal}}`, `{{doneSoFar}}` and `{{files}}` filled; a line
 * whose placeholders all come out empty is left out (`fillPlaceholders`).
 */
export function ruleBuiltHandoff(events: readonly SessionEvent[], template = normalizeText(BUILTIN_PROMPTS["HANDOFF-RULES.md"]!)): string {
  let goal: string | undefined;
  let doneSoFar = "";
  const files: string[] = [];
  const paths = new Map<string, string>();
  let drafting = false;
  const startedFrom = events.find((event) => event.type === "started_from");
  for (const event of events) {
    if (event.type === "user_message") {
      drafting = isHandoffRequest(event);
      // Recall, extension prompts and operational notices may precede the developer.
      const workflowRequest = event.notice === "workflow" && typeof event.typed === "string" ? event.typed.trim() : "";
      if (!drafting && goal === undefined && (!event.by || event.by === "developer" || workflowRequest)) {
        const text = workflowRequest || contentText(event.message);
        // A session started from a Handoff: its first message is that Handoff, whose Goal carries on.
        goal = startedFrom && text === String(startedFrom.text).trim() ? (sectionOf(text, "Goal") ?? text) : text;
      }
    } else if (drafting) {
      // Nothing a drafting turn did is part of the work.
      continue;
    } else if (event.type === "assistant_message") {
      // A reply cut off by an error or Ctrl+C is not the model's last word.
      const message = event.message as { stopReason?: unknown } | undefined;
      const text = contentText(event.message);
      if (text && message?.stopReason !== "error" && message?.stopReason !== "aborted") doneSoFar = text;
    } else if (event.type === "tool_call" && WRITING_TOOLS.has(asOp(String(event.name), event.arguments).name)) {
      const path = (event.arguments as { path?: unknown } | undefined)?.path;
      if (typeof path === "string") paths.set(String(event.toolCallId), path);
    } else if (event.type === "tool_result") {
      const message = event.message as { toolCallId?: unknown; isError?: unknown } | undefined;
      const path = paths.get(String(message?.toolCallId));
      if (path !== undefined && !message?.isError && !files.includes(path)) files.push(path);
    }
  }
  const values = { goal: goal ?? "", doneSoFar, files: files.map((file) => `- ${file}`).join("\n") };
  return fillPlaceholders(template, values).trim();
}

/** The text of a recorded message's content, trimmed. */
function contentText(message: unknown): string {
  return textOf((message as { content?: unknown } | undefined)?.content).trim();
}

/** The body of a Handoff's level-two section, trimmed; undefined when it has no such heading. */
function sectionOf(text: string, heading: string): string | undefined {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start < 0) return undefined;
  const end = lines.findIndex((line, i) => i > start && line.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
}
