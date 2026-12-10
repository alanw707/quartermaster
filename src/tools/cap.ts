import type { AgentToolResult } from "@mariozechner/pi-agent-core";

/** Characters of tool output let through to the model when no cap is chosen. */
export const DEFAULT_TOOL_OUTPUT_CAP = 30_000;

/** Recorded in a tool result's `details.cut` when its output was cut. */
export type Cut = { totalChars: number; keptChars: number };

/**
 * Cut a tool result's text down to `cap` characters and say so in the result
 * itself, so the model knows it has not seen everything. Returns undefined
 * when the result is within the cap and needs no change.
 */
export function capResult(result: AgentToolResult<unknown>, cap: number): AgentToolResult<unknown> | undefined {
  const totalChars = result.content.reduce((sum, block) => sum + (block.type === "text" ? block.text.length : 0), 0);
  if (totalChars <= cap) return undefined;

  let left = cap;
  const content: AgentToolResult<unknown>["content"] = [];
  for (const block of result.content) {
    if (block.type !== "text") {
      content.push(block);
      continue;
    }
    if (left === 0) continue;
    const text = block.text.slice(0, left);
    left -= text.length;
    content.push({ ...block, text });
  }
  const notice = `\n\n[Output cut: this is the first ${cap} of ${totalChars} characters; ${totalChars - cap} characters were left out.]`;
  // The notice joins the last kept text, so it reads as one block whatever the provider does with block boundaries.
  const last = content.at(-1);
  if (last?.type === "text") content[content.length - 1] = { ...last, text: last.text + notice };
  else content.push({ type: "text", text: notice });
  const cut: Cut = { totalChars, keptChars: cap };
  const details = typeof result.details === "object" && result.details !== null ? result.details : {};
  return { ...result, content, details: { ...details, cut } };
}

/**
 * Collects a search tool's output lines up to the tool output cap, keeping
 * room for the line that says the output was cut. A search stops as soon as
 * `add` returns false, instead of gathering what the cap would throw away.
 */
export class CappedLines {
  readonly lines: string[] = [];
  private used = 0;
  /** Set once a line did not fit. */
  cut = false;
  private readonly budget: number;

  /** Room kept for the closing notice. */
  static readonly NOTICE_ROOM = 200;

  constructor(cap: number) {
    this.budget = Math.max(0, cap - CappedLines.NOTICE_ROOM);
  }

  /** Add a line; false (and nothing added) when it would pass the cap. */
  add(line: string): boolean {
    if (this.cut) return false;
    const cost = line.length + (this.lines.length > 0 ? 1 : 0);
    if (this.used + cost > this.budget) {
      this.cut = true;
      return false;
    }
    this.lines.push(line);
    this.used += cost;
    return true;
  }

  /** The lines, and when cut, a last line saying so and how to see the rest. */
  text(what: string, narrow: string): string {
    const body = this.lines.join("\n");
    if (!this.cut) return body;
    const notice = `[Output cut at the tool output cap: these are the first ${this.lines.length} ${what}; there are more. ${narrow}]`;
    return body === "" ? notice : `${body}\n\n${notice}`;
  }
}
