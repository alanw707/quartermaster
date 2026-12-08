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
